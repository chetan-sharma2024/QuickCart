import { z } from 'zod';
import { NotificationResourceTypeSchema } from './enums.js';
import { IsoDateSchema, ObjectIdSchema, trimmedStringSchema } from './primitives.js';

export const NOTIFICATION_EVENT_TYPES = [
  'orders.confirmed',
  'orders.preparing',
  'orders.ready_for_pickup',
  'orders.assigned',
  'orders.picked_up',
  'orders.out_for_delivery',
  'orders.delivered',
  'orders.delivery_failed',
  'orders.cancelled',
  'orders.reservation_expired',
  'payments.paid',
  'payments.refund_queued',
  'payments.refund_succeeded',
  'payments.refund_failed',
  'payments.settlement_mismatch',
  'dispatch.assignment_revoked',
  'dispatch.delivery_completed',
  'dispatch.delivery_failed',
  'dispatch.custody_resolved',
] as const;

export const NotificationEventTypeSchema = z.enum(NOTIFICATION_EVENT_TYPES);
export type NotificationEventType = z.infer<typeof NotificationEventTypeSchema>;

export const NOTIFICATION_SORTS = ['created_desc', '-createdAt'] as const;
export const NotificationSortSchema = z.enum(NOTIFICATION_SORTS);
export type NotificationSort = z.infer<typeof NotificationSortSchema>;

/**
 * Approved ASD §05 Notice DTO returned by API-066 and API-068.
 * Never exposes internal database metadata, eventId, purgeAt, or recipient identifiers.
 */
export const NoticeDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  type: trimmedStringSchema(2, 64, 'Notification type'),
  title: trimmedStringSchema(1, 120, 'Notification title'),
  body: trimmedStringSchema(1, 500, 'Notification body'),
  resourceType: NotificationResourceTypeSchema.optional(),
  resourceId: ObjectIdSchema.optional(),
  createdAt: IsoDateSchema,
  readAt: IsoDateSchema.nullable(),
});
export type NoticeDto = z.infer<typeof NoticeDtoSchema>;

const QueryBooleanStringSchema = z
  .union([z.literal('true'), z.literal('false'), z.boolean()])
  .transform((val) => val === true || val === 'true');

export const NotificationsListQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: NotificationSortSchema.default('created_desc'),
  unreadOnly: QueryBooleanStringSchema.optional(),
  type: NotificationEventTypeSchema.optional(),
});
export type NotificationsListQuery = z.infer<typeof NotificationsListQuerySchema>;

export const NotificationsUnreadCountDtoSchema = z.strictObject({
  unreadCount: z.number().int().min(0),
});
export type NotificationsUnreadCountDto = z.infer<typeof NotificationsUnreadCountDtoSchema>;

export const NotificationIdParamSchema = z.strictObject({
  id: ObjectIdSchema,
});
export type NotificationIdParam = z.infer<typeof NotificationIdParamSchema>;

export const SocketNotificationCreatedPayloadSchema = z.strictObject({
  eventId: trimmedStringSchema(1, 128, 'Event ID'),
  notificationId: ObjectIdSchema,
  type: trimmedStringSchema(2, 64, 'Notification type'),
  resourceType: NotificationResourceTypeSchema.optional(),
  resourceId: ObjectIdSchema.optional(),
  emittedAt: IsoDateSchema,
});
export type SocketNotificationCreatedPayload = z.infer<
  typeof SocketNotificationCreatedPayloadSchema
>;
