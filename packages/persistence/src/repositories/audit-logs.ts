import { Types } from 'mongoose';
import {
  AuditLogInputSchema,
  ObjectIdSchema,
  type AggregateType,
  type AuditLogInput,
} from '@quickcart/contracts';
import {
  AuditLogModel,
  type AuditLogAttrs,
  type AuditLogDocument,
} from '../models/AuditLogModel.js';
import { isMongoDuplicateKeyError, type PersistenceSession } from '../transactions.js';

export interface AppendAuditLogResult {
  created: boolean;
  deduplicated: boolean;
  auditLog: AuditLogDocument;
}

/**
 * Append-only AuditLog writer (DSS §19).
 * Deduplicates replay attempts on unique `operationKey` and intentionally
 * exposes ZERO update or delete operations.
 */
export async function appendAuditLog(
  input: AuditLogInput,
  session?: PersistenceSession,
): Promise<AppendAuditLogResult> {
  const parsed = AuditLogInputSchema.parse(input);
  const actorIdObj = parsed.actorId ? new Types.ObjectId(parsed.actorId) : null;
  const entityIdObj = new Types.ObjectId(parsed.entityId);

  try {
    const [createdDoc] = await AuditLogModel.create(
      [
        {
          actorType: parsed.actorType,
          actorId: actorIdObj,
          action: parsed.action,
          entityType: parsed.entityType,
          entityId: entityIdObj,
          ...(parsed.before !== undefined ? { before: parsed.before } : {}),
          ...(parsed.after !== undefined ? { after: parsed.after } : {}),
          ...(parsed.reason !== undefined ? { reason: parsed.reason } : {}),
          correlationId: parsed.correlationId,
          operationKey: parsed.operationKey,
          occurredAt: parsed.occurredAt ?? new Date(),
        },
      ],
      session ? { session } : undefined,
    );
    if (!createdDoc) {
      throw new Error('Failed to insert AuditLog entry.');
    }
    return {
      created: true,
      deduplicated: false,
      auditLog: createdDoc,
    };
  } catch (error: unknown) {
    if (!isMongoDuplicateKeyError(error)) {
      throw error;
    }

    const existing = await AuditLogModel.findOne(
      { operationKey: parsed.operationKey },
      null,
      session ? { session } : undefined,
    ).exec();

    if (!existing) {
      throw error;
    }
    return {
      created: false,
      deduplicated: true,
      auditLog: existing,
    };
  }
}

export async function findAuditLogByOperationKey(
  operationKey: string,
  session?: PersistenceSession,
): Promise<AuditLogDocument | null> {
  return AuditLogModel.findOne(
    { operationKey: operationKey.trim() },
    null,
    session ? { session } : undefined,
  ).exec();
}

export type AuditLogRecord = AuditLogAttrs & { _id: Types.ObjectId };

export interface ListAdminAuditLogsInput {
  actorId?: string;
  entityType?: AggregateType;
  entityId?: string;
  action?: string;
  occurredFrom?: Date;
  occurredTo?: Date;
  sort?: 'newest' | 'oldest';
  cursor?: {
    occurredAt: Date;
    id: string;
  };
  limit?: number;
  session?: PersistenceSession;
}

export interface ListAdminAuditLogsResult {
  items: AuditLogRecord[];
  hasMore: boolean;
}

export async function listAdminAuditLogsPaginated(
  input: ListAdminAuditLogsInput,
): Promise<ListAdminAuditLogsResult> {
  const andConditions: Array<Record<string, unknown>> = [];

  if (input.actorId) {
    andConditions.push({ actorId: new Types.ObjectId(ObjectIdSchema.parse(input.actorId)) });
  }
  if (input.entityType) {
    andConditions.push({ entityType: input.entityType });
  }
  if (input.entityId) {
    andConditions.push({ entityId: new Types.ObjectId(ObjectIdSchema.parse(input.entityId)) });
  }
  if (input.action) {
    andConditions.push({ action: input.action.trim() });
  }
  if (input.occurredFrom || input.occurredTo) {
    const range: Record<string, Date> = {};
    if (input.occurredFrom) {
      range['$gte'] = input.occurredFrom;
    }
    if (input.occurredTo) {
      range['$lt'] = input.occurredTo;
    }
    andConditions.push({ occurredAt: range });
  }

  const sortDirection = input.sort === 'oldest' ? 1 : -1;
  if (input.cursor) {
    const cursorObjId = new Types.ObjectId(ObjectIdSchema.parse(input.cursor.id));
    if (sortDirection === -1) {
      andConditions.push({
        $or: [
          { occurredAt: { $lt: input.cursor.occurredAt } },
          { occurredAt: input.cursor.occurredAt, _id: { $lt: cursorObjId } },
        ],
      });
    } else {
      andConditions.push({
        $or: [
          { occurredAt: { $gt: input.cursor.occurredAt } },
          { occurredAt: input.cursor.occurredAt, _id: { $gt: cursorObjId } },
        ],
      });
    }
  }

  const filter = andConditions.length > 0 ? { $and: andConditions } : {};
  const limit = Math.max(1, Math.min(input.limit ?? 20, 100));

  const docs = await AuditLogModel.find(
    filter,
    null,
    input.session ? { session: input.session } : undefined,
  )
    .sort({ occurredAt: sortDirection, _id: sortDirection })
    .limit(limit + 1)
    .lean<AuditLogRecord[]>()
    .exec();

  const hasMore = docs.length > limit;
  return {
    items: hasMore ? docs.slice(0, limit) : docs,
    hasMore,
  };
}

export async function queryAuditLogs(filters: {
  entityType?: AggregateType;
  entityId?: string;
  actorId?: string;
  limit?: number;
  session?: PersistenceSession;
}): Promise<AuditLogDocument[]> {
  const mongoFilter: Record<string, unknown> = {};
  if (filters.entityType) {
    mongoFilter['entityType'] = filters.entityType;
  }
  if (filters.entityId) {
    mongoFilter['entityId'] = new Types.ObjectId(ObjectIdSchema.parse(filters.entityId));
  }
  if (filters.actorId) {
    mongoFilter['actorId'] = new Types.ObjectId(ObjectIdSchema.parse(filters.actorId));
  }

  const limit = Math.max(1, Math.min(filters.limit ?? 50, 200));

  return AuditLogModel.find(
    mongoFilter,
    null,
    filters.session ? { session: filters.session } : undefined,
  )
    .sort({ occurredAt: -1, _id: -1 })
    .limit(limit)
    .exec();
}
