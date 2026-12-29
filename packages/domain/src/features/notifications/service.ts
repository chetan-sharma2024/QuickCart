import type { Types } from 'mongoose';
import {
  NotificationEventTypeSchema,
  NotificationIdParamSchema,
  NotificationsListQuerySchema,
  NotificationsUnreadCountDtoSchema,
  ObjectIdSchema,
  type NoticeDto,
  type NotificationEventType,
  type NotificationResourceType,
  type NotificationsUnreadCountDto,
  type PaginationMeta,
} from '@quickcart/contracts';
import {
  countUnreadNotificationsForUser,
  createNotificationIdempotent,
  enqueueEventOutbox,
  findActiveAdminUserIds,
  findUserByIdLean,
  listNotificationsPageForUser,
  markNotificationRead,
  type CreateNotificationResult,
  type PersistenceSession,
  type UserRecord,
} from '@quickcart/persistence';
import {
  computeNotificationsFilterDigest,
  decodeNotificationsCursor,
  encodeNotificationsCursor,
} from './cursor.js';
import { toNoticeDto } from './dto.js';
import { NotificationsDomainError } from './errors.js';
import { assertActiveNotificationActor, assertSafeNotificationText } from './rules.js';

export interface CreatePersistentNotificationInput {
  userId: Types.ObjectId | string;
  type: NotificationEventType;
  title: string;
  body: string;
  resourceType?: NotificationResourceType;
  resourceId?: Types.ObjectId | string;
  eventId: string;
  purgeAt?: Date | null;
}

export async function createPersistentNotificationWithOutbox(
  input: CreatePersistentNotificationInput,
  session: PersistenceSession,
): Promise<CreateNotificationResult> {
  const validType = NotificationEventTypeSchema.parse(input.type);
  const title = input.title.trim().slice(0, 120);
  const body = input.body.trim().slice(0, 500);
  assertSafeNotificationText({ title, body });

  const userIdStr =
    typeof input.userId === 'string'
      ? ObjectIdSchema.parse(input.userId)
      : input.userId.toHexString();
  const resourceIdStr =
    input.resourceId !== undefined
      ? typeof input.resourceId === 'string'
        ? ObjectIdSchema.parse(input.resourceId)
        : input.resourceId.toHexString()
      : undefined;

  const hasResource = input.resourceType !== undefined && resourceIdStr !== undefined;
  const createdResult = await createNotificationIdempotent(
    {
      userId: userIdStr,
      type: validType,
      title,
      body,
      ...(hasResource ? { resourceType: input.resourceType, resourceId: resourceIdStr } : {}),
      eventId: input.eventId,
      readAt: null,
      purgeAt: input.purgeAt ?? null,
    },
    session,
  );

  if (createdResult.created) {
    const notificationId = createdResult.notification._id.toHexString();
    await enqueueEventOutbox(
      {
        eventId: `notif:${notificationId}:v1`,
        eventType: 'notifications.created',
        aggregateType: 'Notification',
        aggregateId: notificationId,
        aggregateVersion: 1,
        audience: {
          kind: 'user',
          userIds: [userIdStr],
        },
        payload: {
          notificationId,
          eventId: input.eventId,
          type: validType,
          ...(hasResource ? { resourceType: input.resourceType, resourceId: resourceIdStr } : {}),
          createdAt: (createdResult.notification.createdAt ?? new Date()).toISOString(),
        },
      },
      session,
    );
  }

  return createdResult;
}

export async function notifyActiveAdminsWithOutbox(
  input: {
    baseEventId: string;
    type: NotificationEventType;
    title: string;
    body: string;
    resourceType?: NotificationResourceType;
    resourceId?: Types.ObjectId | string;
    purgeAt?: Date | null;
  },
  session: PersistenceSession,
): Promise<number> {
  const adminIds = await findActiveAdminUserIds(session);
  const sortedHexIds = Array.from(new Set(adminIds.map((id) => id.toHexString()))).sort();

  let createdCount = 0;
  for (const adminHex of sortedHexIds) {
    const res = await createPersistentNotificationWithOutbox(
      {
        userId: adminHex,
        type: input.type,
        title: input.title,
        body: input.body,
        ...(input.resourceType !== undefined ? { resourceType: input.resourceType } : {}),
        ...(input.resourceId !== undefined ? { resourceId: input.resourceId } : {}),
        eventId: `${input.baseEventId}:admin:${adminHex}`,
        purgeAt: input.purgeAt ?? null,
      },
      session,
    );
    if (res.created) {
      createdCount += 1;
    }
  }
  return createdCount;
}

async function loadActiveNotificationActor(userId: string): Promise<UserRecord> {
  const parsedId = ObjectIdSchema.safeParse(userId);
  if (!parsedId.success) {
    throw new NotificationsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  const user = await findUserByIdLean(parsedId.data);
  assertActiveNotificationActor(user);
  return user;
}

/**
 * API-066 GET /api/notifications
 */
export async function listUserNotificationsService(
  userId: string,
  rawQuery: unknown,
): Promise<{ items: NoticeDto[]; meta: PaginationMeta }> {
  const user = await loadActiveNotificationActor(userId);
  const parsedQuery = NotificationsListQuerySchema.safeParse(rawQuery ?? {});
  if (!parsedQuery.success) {
    throw new NotificationsDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: 'Notification list query parameters are invalid.',
      details: parsedQuery.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        code: 'FILTER_INVALID',
        message: issue.message,
      })),
    });
  }

  const query = parsedQuery.data;
  const filterDigest = computeNotificationsFilterDigest({
    userId: user._id.toHexString(),
    sort: query.sort,
    unreadOnly: Boolean(query.unreadOnly),
    type: query.type ?? null,
    limit: query.limit,
  });

  const cursor = query.cursor ? decodeNotificationsCursor(query.cursor, filterDigest) : undefined;
  const page = await listNotificationsPageForUser({
    userId: user._id,
    unreadOnly: query.unreadOnly,
    type: query.type,
    limit: query.limit,
    cursor,
  });

  const lastItem = page.items[page.items.length - 1];
  const nextCursor =
    page.hasMore && lastItem
      ? encodeNotificationsCursor({ createdAt: lastItem.createdAt, id: lastItem._id }, filterDigest)
      : null;

  return {
    items: page.items.map(toNoticeDto),
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

/**
 * API-067 GET /api/notifications/unread-count
 */
export async function getUserUnreadNotificationCountService(
  userId: string,
): Promise<NotificationsUnreadCountDto> {
  const user = await loadActiveNotificationActor(userId);
  const unreadCount = await countUnreadNotificationsForUser(user._id);
  return NotificationsUnreadCountDtoSchema.parse({ unreadCount });
}

/**
 * API-068 PATCH /api/notifications/:id/read
 */
export async function markUserNotificationReadService(
  userId: string,
  rawNotificationId: string,
  now?: Date,
): Promise<NoticeDto> {
  const user = await loadActiveNotificationActor(userId);
  const parsedParam = NotificationIdParamSchema.safeParse({ id: rawNotificationId });
  if (!parsedParam.success) {
    throw new NotificationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Notification not found.',
    });
  }

  const updated = await markNotificationRead({
    notificationId: parsedParam.data.id,
    userId: user._id.toHexString(),
    now,
  });
  if (!updated) {
    throw new NotificationsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Notification not found.',
    });
  }

  return toNoticeDto(updated);
}
