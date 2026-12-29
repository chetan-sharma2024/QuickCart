import { Types, type QueryFilter } from 'mongoose';
import {
  NotificationInputSchema,
  ObjectIdSchema,
  type NotificationInput,
} from '@quickcart/contracts';
import {
  NotificationModel,
  type NotificationAttrs,
  type NotificationDocument,
} from '../models/NotificationModel.js';
import { isMongoDuplicateKeyError, type PersistenceSession } from '../transactions.js';

export type NotificationRecord = NotificationAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export interface NotificationsCursorPosition {
  createdAt: Date;
  id: Types.ObjectId;
}

export interface ListNotificationsPageInput {
  userId: Types.ObjectId | string;
  unreadOnly?: boolean;
  type?: string;
  limit: number;
  cursor?: NotificationsCursorPosition;
  session?: PersistenceSession;
}

export interface ListNotificationsPageResult {
  items: NotificationRecord[];
  hasMore: boolean;
}

export interface CreateNotificationResult {
  created: boolean;
  deduplicated: boolean;
  notification: NotificationDocument;
}

/**
 * Inserts a user-scoped notification idempotently on `(userId, eventId, type)`.
 * Duplicate recipients/events resolve to the existing notification without throwing E11000.
 */
export async function createNotificationIdempotent(
  input: NotificationInput,
  session?: PersistenceSession,
): Promise<CreateNotificationResult> {
  const parsed = NotificationInputSchema.parse(input);
  const userIdObj = new Types.ObjectId(parsed.userId);
  const resourceIdObj = parsed.resourceId ? new Types.ObjectId(parsed.resourceId) : undefined;

  try {
    const [createdDoc] = await NotificationModel.create(
      [
        {
          userId: userIdObj,
          type: parsed.type,
          title: parsed.title,
          body: parsed.body,
          ...(parsed.resourceType !== undefined ? { resourceType: parsed.resourceType } : {}),
          ...(resourceIdObj !== undefined ? { resourceId: resourceIdObj } : {}),
          eventId: parsed.eventId,
          readAt: parsed.readAt,
          purgeAt: parsed.purgeAt ?? null,
        },
      ],
      session ? { session } : undefined,
    );
    if (!createdDoc) {
      throw new Error('Failed to create notification record.');
    }
    return {
      created: true,
      deduplicated: false,
      notification: createdDoc,
    };
  } catch (error: unknown) {
    if (!isMongoDuplicateKeyError(error)) {
      throw error;
    }

    const existing = await NotificationModel.findOne(
      {
        userId: userIdObj,
        eventId: parsed.eventId,
        type: parsed.type,
      },
      null,
      session ? { session } : undefined,
    ).exec();

    if (!existing) {
      throw error;
    }

    return {
      created: false,
      deduplicated: true,
      notification: existing,
    };
  }
}

export async function listNotificationsForUser(options: {
  userId: string;
  unreadOnly?: boolean;
  limit?: number;
  session?: PersistenceSession;
}): Promise<NotificationDocument[]> {
  const validUserId = ObjectIdSchema.parse(options.userId);
  const limit = Math.max(1, Math.min(options.limit ?? 20, 100));
  const filter: Record<string, unknown> = {
    userId: new Types.ObjectId(validUserId),
  };
  if (options.unreadOnly) {
    filter['readAt'] = null;
  }

  return NotificationModel.find(
    filter,
    null,
    options.session ? { session: options.session } : undefined,
  )
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .exec();
}

export async function listNotificationsPageForUser(
  input: ListNotificationsPageInput,
): Promise<ListNotificationsPageResult> {
  const userObjId =
    typeof input.userId === 'string'
      ? new Types.ObjectId(ObjectIdSchema.parse(input.userId))
      : input.userId;
  const limit = Math.max(1, Math.min(input.limit, 100));
  const conditions: QueryFilter<NotificationAttrs>[] = [{ userId: userObjId }];

  if (input.unreadOnly) {
    conditions.push({ readAt: null });
  }
  if (input.type) {
    conditions.push({ type: input.type });
  }
  if (input.cursor) {
    conditions.push({
      $or: [
        { createdAt: { $lt: input.cursor.createdAt } },
        { createdAt: { $eq: input.cursor.createdAt }, _id: { $lt: input.cursor.id } },
      ],
    });
  }

  const filter: QueryFilter<NotificationAttrs> =
    conditions.length === 1 ? conditions[0]! : { $and: conditions };

  const query = NotificationModel.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1)
    .lean<NotificationRecord[]>();

  if (input.session) {
    query.session(input.session);
  }

  const rows = await query.exec();
  const hasMore = rows.length > limit;
  return {
    items: hasMore ? rows.slice(0, limit) : rows,
    hasMore,
  };
}

export async function countUnreadNotificationsForUser(
  userId: Types.ObjectId | string,
  session?: PersistenceSession,
): Promise<number> {
  const userObjId =
    typeof userId === 'string' ? new Types.ObjectId(ObjectIdSchema.parse(userId)) : userId;
  const query = NotificationModel.countDocuments({
    userId: userObjId,
    readAt: null,
  });
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function findNotificationByIdForUserLean(
  notificationId: Types.ObjectId | string,
  userId: Types.ObjectId | string,
  session?: PersistenceSession,
): Promise<NotificationRecord | null> {
  const notifObjId =
    typeof notificationId === 'string'
      ? new Types.ObjectId(ObjectIdSchema.parse(notificationId))
      : notificationId;
  const userObjId =
    typeof userId === 'string' ? new Types.ObjectId(ObjectIdSchema.parse(userId)) : userId;

  const query = NotificationModel.findOne({
    _id: notifObjId,
    userId: userObjId,
  }).lean<NotificationRecord>();
  if (session) {
    query.session(session);
  }
  return query.exec();
}

export async function markNotificationRead(options: {
  notificationId: string;
  userId: string;
  now?: Date;
  session?: PersistenceSession;
}): Promise<NotificationDocument | null> {
  const validNotificationId = ObjectIdSchema.parse(options.notificationId);
  const validUserId = ObjectIdSchema.parse(options.userId);
  const readAt = options.now ?? new Date();

  await NotificationModel.updateOne(
    {
      _id: new Types.ObjectId(validNotificationId),
      userId: new Types.ObjectId(validUserId),
      readAt: null,
    },
    { $set: { readAt } },
    options.session ? { session: options.session } : undefined,
  ).exec();

  return NotificationModel.findOne(
    {
      _id: new Types.ObjectId(validNotificationId),
      userId: new Types.ObjectId(validUserId),
    },
    null,
    options.session ? { session: options.session } : undefined,
  ).exec();
}
