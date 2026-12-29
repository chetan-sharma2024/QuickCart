import {
  ADMIN_OPERATIONS_ROOM,
  AssignmentRevokedEventPayloadSchema,
  AssignmentTakenEventPayloadSchema,
  ChatMessageDtoSchema,
  DELIVERY_PARTNERS_ROOM,
  NewDeliveryRequestEventPayloadSchema,
  OrderStatusSchema,
  OrderStatusUpdatedEventPayloadSchema,
  SocketChatReadUpdatedPayloadSchema,
  SocketNotificationCreatedPayloadSchema,
  buildAssignmentRoom,
  buildUserRoom,
  type AssignmentRevokedEventPayload,
  type AssignmentTakenEventPayload,
  type ChatMessageDto,
  type NewDeliveryRequestEventPayload,
  type OrderStatusUpdatedEventPayload,
  type SocketChatReadUpdatedPayload,
  type SocketNotificationCreatedPayload,
} from '@quickcart/contracts';
import type { EventOutboxAttrs } from '@quickcart/persistence';
import type { Types } from 'mongoose';

export const STAGE_10_ORDER_OUTBOX_EVENT_TYPES = [
  'orders.created',
  'orders.confirmed',
  'orders.preparing',
  'orders.ready_for_pickup',
  'orders.assigned',
  'orders.cancelled',
  'orders.reservation_expired',
  'orders.payment_retry_started',
] as const;

export type Stage10OrderOutboxEventType = (typeof STAGE_10_ORDER_OUTBOX_EVENT_TYPES)[number];

export const STAGE_12_ORDER_OUTBOX_EVENT_TYPES = [
  ...STAGE_10_ORDER_OUTBOX_EVENT_TYPES,
  'orders.picked_up',
  'orders.out_for_delivery',
  'orders.delivery_failed',
  'orders.delivered',
] as const;

export type Stage12OrderOutboxEventType = (typeof STAGE_12_ORDER_OUTBOX_EVENT_TYPES)[number];

export const STAGE_11_DISPATCH_OUTBOX_EVENT_TYPES = [
  'dispatch.new_delivery_request',
  'dispatch.assignment_taken',
  'dispatch.assignment_revoked',
] as const;

export type Stage11DispatchOutboxEventType = (typeof STAGE_11_DISPATCH_OUTBOX_EVENT_TYPES)[number];

export const STAGE_13_CHAT_OUTBOX_EVENT_TYPES = [
  'chat.message_created',
  'chat.read_updated',
] as const;

export type Stage13ChatOutboxEventType = (typeof STAGE_13_CHAT_OUTBOX_EVENT_TYPES)[number];

export const STAGE_15_NOTIFICATION_OUTBOX_EVENT_TYPES = ['notifications.created'] as const;

export type Stage15NotificationOutboxEventType =
  (typeof STAGE_15_NOTIFICATION_OUTBOX_EVENT_TYPES)[number];

const STAGE_12_ORDER_EVENT_SET = new Set<string>(STAGE_12_ORDER_OUTBOX_EVENT_TYPES);

export type MappedSocketOutboxDispatch =
  | {
      eventName: 'order-status-updated';
      payload: OrderStatusUpdatedEventPayload;
      rooms: string[];
      stopTrackingAssignment?: {
        assignmentId: string;
        orderId: string;
        reason: string;
        status: 'ended';
      };
      evictCourierAssignmentAccess?: {
        userId: string;
        assignmentId: string;
        orderId: string;
        reason: 'assignment_failed' | 'assignment_completed';
      };
    }
  | {
      eventName: 'new-delivery-request';
      payload: NewDeliveryRequestEventPayload;
      rooms: string[];
    }
  | {
      eventName: 'assignment-taken';
      payload: AssignmentTakenEventPayload;
      rooms: string[];
    }
  | {
      eventName: 'assignment-revoked';
      payload: AssignmentRevokedEventPayload;
      rooms: string[];
      evictAssignmentAccess?: {
        userId: string;
        assignmentId: string;
        orderId: string;
      };
    }
  | {
      eventName: 'receive-chat-message';
      payload: ChatMessageDto;
      rooms: string[];
    }
  | {
      eventName: 'chat-read-updated';
      payload: SocketChatReadUpdatedPayload;
      rooms: string[];
    }
  | {
      eventName: 'notification-created';
      payload: SocketNotificationCreatedPayload;
      rooms: string[];
    };

export type MapOutboxEventResult =
  | {
      kind: 'dispatch';
      dispatch: MappedSocketOutboxDispatch;
    }
  | {
      kind: 'ignore';
      reason: 'NON_SOCKET_EVENT_TYPE' | 'STAGE_NOT_ACTIVE';
    };

function resolveOrderStatusFromOutbox(
  eventType: Stage12OrderOutboxEventType,
  rawStatus: unknown,
): string {
  if (typeof rawStatus === 'string' && OrderStatusSchema.safeParse(rawStatus).success) {
    return rawStatus;
  }

  switch (eventType) {
    case 'orders.created':
    case 'orders.payment_retry_started':
      return 'Pending';
    case 'orders.confirmed':
      return 'Confirmed';
    case 'orders.preparing':
      return 'Preparing';
    case 'orders.ready_for_pickup':
      return 'ReadyForPickup';
    case 'orders.assigned':
      return 'Assigned';
    case 'orders.picked_up':
      return 'PickedUp';
    case 'orders.out_for_delivery':
      return 'OutForDelivery';
    case 'orders.delivery_failed':
      return 'DeliveryFailed';
    case 'orders.delivered':
      return 'Delivered';
    case 'orders.cancelled':
    case 'orders.reservation_expired':
      return 'Cancelled';
  }
}

function resolveUpdatedAtIso(
  event: EventOutboxAttrs & { _id?: Types.ObjectId },
  emittedAt: string,
): string {
  const rawPayloadUpdatedAt = event.payload['updatedAt'];
  if (typeof rawPayloadUpdatedAt === 'string' && !Number.isNaN(Date.parse(rawPayloadUpdatedAt))) {
    return new Date(rawPayloadUpdatedAt).toISOString();
  }
  if (event.createdAt instanceof Date && !Number.isNaN(event.createdAt.getTime())) {
    return event.createdAt.toISOString();
  }
  return emittedAt;
}

/**
 * Maps committed Stage 07-12 `EventOutbox` records into minimal non-PII Socket.io
 * broadcasts targeted solely at authorized user / assignment / tracking / admin / eligible-courier rooms.
 */
export function mapOutboxEventToSocketDispatch(
  event: EventOutboxAttrs & { _id?: Types.ObjectId },
  now: Date = new Date(),
): MapOutboxEventResult {
  const emittedAt = now.toISOString();

  if (event.eventType === 'dispatch.new_delivery_request') {
    const assignmentId =
      typeof event.payload['id'] === 'string'
        ? event.payload['id']
        : event.aggregateId.toHexString();
    const payload = NewDeliveryRequestEventPayloadSchema.parse({
      eventId: event.eventId,
      id: assignmentId,
      orderId: event.payload['orderId'],
      orderNumber: event.payload['orderNumber'],
      attemptNumber: event.payload['attemptNumber'],
      coarseArea: event.payload['coarseArea'],
      itemCount: event.payload['itemCount'],
      payoutMinor: event.payload['payoutMinor'],
      currency: event.payload['currency'],
      expiresAt: event.payload['expiresAt'],
      version: event.payload['version'] ?? event.aggregateVersion,
      emittedAt,
    });
    return {
      kind: 'dispatch',
      dispatch: {
        eventName: 'new-delivery-request',
        payload,
        rooms: [DELIVERY_PARTNERS_ROOM],
      },
    };
  }

  if (event.eventType === 'dispatch.assignment_taken') {
    const assignmentId =
      typeof event.payload['assignmentId'] === 'string'
        ? event.payload['assignmentId']
        : event.aggregateId.toHexString();
    const payload = AssignmentTakenEventPayloadSchema.parse({
      eventId: event.eventId,
      assignmentId,
      orderId: event.payload['orderId'],
      version: event.payload['version'] ?? event.aggregateVersion,
      takenAt: event.payload['takenAt'] ?? emittedAt,
      emittedAt,
    });
    return {
      kind: 'dispatch',
      dispatch: {
        eventName: 'assignment-taken',
        payload,
        rooms: [DELIVERY_PARTNERS_ROOM],
      },
    };
  }

  if (event.eventType === 'dispatch.assignment_revoked') {
    const assignmentId =
      typeof event.payload['assignmentId'] === 'string'
        ? event.payload['assignmentId']
        : event.aggregateId.toHexString();
    const orderId = typeof event.payload['orderId'] === 'string' ? event.payload['orderId'] : '';
    const formerCourierId =
      typeof event.payload['formerCourierId'] === 'string'
        ? event.payload['formerCourierId']
        : null;

    const payload = AssignmentRevokedEventPayloadSchema.parse({
      eventId: event.eventId,
      assignmentId,
      orderId,
      reason: event.payload['reason'] ?? 'Assignment revoked',
      revokedAt: event.payload['revokedAt'] ?? emittedAt,
      emittedAt,
    });

    const roomSet = new Set<string>([buildAssignmentRoom(assignmentId), ADMIN_OPERATIONS_ROOM]);
    if (formerCourierId) {
      roomSet.add(buildUserRoom(formerCourierId));
    } else {
      roomSet.add(DELIVERY_PARTNERS_ROOM);
    }

    return {
      kind: 'dispatch',
      dispatch: {
        eventName: 'assignment-revoked',
        payload,
        rooms: Array.from(roomSet),
        ...(formerCourierId
          ? {
              evictAssignmentAccess: {
                userId: formerCourierId,
                assignmentId,
                orderId,
              },
            }
          : {}),
      },
    };
  }

  if (event.eventType === 'chat.message_created') {
    const payload = ChatMessageDtoSchema.parse(event.payload);
    const roomSet = new Set<string>([buildAssignmentRoom(payload.assignmentId)]);
    if (Array.isArray(event.audience.userIds)) {
      for (const userId of event.audience.userIds as Array<Types.ObjectId | string>) {
        roomSet.add(buildUserRoom(typeof userId === 'string' ? userId : userId.toHexString()));
      }
    }
    return {
      kind: 'dispatch',
      dispatch: {
        eventName: 'receive-chat-message',
        payload,
        rooms: Array.from(roomSet),
      },
    };
  }

  if (event.eventType === 'chat.read_updated') {
    const payload = SocketChatReadUpdatedPayloadSchema.parse({
      assignmentId: event.payload['assignmentId'],
      userId: event.payload['userId'],
      lastReadMessageId: event.payload['lastReadMessageId'],
      readAt: event.payload['readAt'],
    });
    const roomSet = new Set<string>();
    if (event.audience.kind === 'assignment') {
      roomSet.add(buildAssignmentRoom(payload.assignmentId));
    }
    if (Array.isArray(event.audience.userIds)) {
      for (const userId of event.audience.userIds as Array<Types.ObjectId | string>) {
        roomSet.add(buildUserRoom(typeof userId === 'string' ? userId : userId.toHexString()));
      }
    }
    return {
      kind: 'dispatch',
      dispatch: {
        eventName: 'chat-read-updated',
        payload,
        rooms: Array.from(roomSet),
      },
    };
  }

  if (event.eventType === 'notifications.created') {
    const resourceType =
      typeof event.payload['resourceType'] === 'string' ? event.payload['resourceType'] : undefined;
    const resourceId =
      typeof event.payload['resourceId'] === 'string' ? event.payload['resourceId'] : undefined;

    const payload = SocketNotificationCreatedPayloadSchema.parse({
      eventId:
        typeof event.payload['eventId'] === 'string' ? event.payload['eventId'] : event.eventId,
      notificationId:
        typeof event.payload['notificationId'] === 'string'
          ? event.payload['notificationId']
          : event.aggregateId.toHexString(),
      type: event.payload['type'],
      ...(resourceType !== undefined && resourceId !== undefined
        ? { resourceType, resourceId }
        : {}),
      emittedAt,
    });

    const roomSet = new Set<string>();
    if (event.audience.kind === 'user' && Array.isArray(event.audience.userIds)) {
      for (const userId of event.audience.userIds as Array<Types.ObjectId | string>) {
        roomSet.add(buildUserRoom(typeof userId === 'string' ? userId : userId.toHexString()));
      }
    }

    return {
      kind: 'dispatch',
      dispatch: {
        eventName: 'notification-created',
        payload,
        rooms: Array.from(roomSet),
      },
    };
  }

  if (!STAGE_12_ORDER_EVENT_SET.has(event.eventType)) {
    if (
      event.eventType.startsWith('dispatch.') ||
      event.eventType.startsWith('tracking.') ||
      event.eventType.startsWith('chat.') ||
      event.eventType.startsWith('handover.')
    ) {
      return { kind: 'ignore', reason: 'STAGE_NOT_ACTIVE' };
    }
    return { kind: 'ignore', reason: 'NON_SOCKET_EVENT_TYPE' };
  }

  const orderIdRaw =
    typeof event.payload['orderId'] === 'string'
      ? event.payload['orderId']
      : event.aggregateId.toHexString();
  const rawVersion = event.payload['version'];
  const version =
    typeof rawVersion === 'number' && Number.isSafeInteger(rawVersion) && rawVersion >= 0
      ? rawVersion
      : event.aggregateVersion;

  const updatedAt = resolveUpdatedAtIso(event, emittedAt);
  const status = resolveOrderStatusFromOutbox(
    event.eventType as Stage12OrderOutboxEventType,
    event.payload['orderStatus'],
  );

  const payload = OrderStatusUpdatedEventPayloadSchema.parse({
    eventId: event.eventId,
    orderId: orderIdRaw,
    status,
    version,
    updatedAt,
    emittedAt,
  });

  const roomSet = new Set<string>();

  if (event.audience.kind === 'user' && Array.isArray(event.audience.userIds)) {
    for (const userId of event.audience.userIds) {
      roomSet.add(buildUserRoom(userId.toHexString()));
    }
  } else if (event.audience.kind === 'assignment') {
    if (event.audience.assignmentId) {
      roomSet.add(buildAssignmentRoom(event.audience.assignmentId.toHexString()));
    }
    if (Array.isArray(event.audience.userIds)) {
      for (const userId of event.audience.userIds) {
        roomSet.add(buildUserRoom(userId.toHexString()));
      }
    }
  }

  // Verified active admins watch live operational status shifts across orders on M02/M03/M10.
  roomSet.add(ADMIN_OPERATIONS_ROOM);

  const assignmentIdFromEvent =
    typeof event.payload['assignmentId'] === 'string'
      ? event.payload['assignmentId']
      : event.audience.assignmentId
        ? event.audience.assignmentId.toHexString()
        : null;
  const formerCourierId =
    typeof event.payload['formerCourierId'] === 'string' ? event.payload['formerCourierId'] : null;

  const isDeliveryFailed = event.eventType === 'orders.delivery_failed';
  const isDelivered = event.eventType === 'orders.delivered';
  const stopTrackingAssignment =
    assignmentIdFromEvent &&
    (isDeliveryFailed || event.eventType === 'orders.cancelled' || isDelivered)
      ? {
          assignmentId: assignmentIdFromEvent,
          orderId: orderIdRaw,
          reason: isDeliveryFailed
            ? 'Delivery attempt failed; tracking stopped.'
            : `Order moved to ${status}; tracking ended.`,
          status: 'ended' as const,
        }
      : undefined;

  const evictCourierAssignmentAccess =
    (isDeliveryFailed || isDelivered) && assignmentIdFromEvent && formerCourierId
      ? {
          userId: formerCourierId,
          assignmentId: assignmentIdFromEvent,
          orderId: orderIdRaw,
          reason: isDeliveryFailed
            ? ('assignment_failed' as const)
            : ('assignment_completed' as const),
        }
      : undefined;

  return {
    kind: 'dispatch',
    dispatch: {
      eventName: 'order-status-updated',
      payload,
      rooms: Array.from(roomSet),
      ...(stopTrackingAssignment ? { stopTrackingAssignment } : {}),
      ...(evictCourierAssignmentAccess ? { evictCourierAssignmentAccess } : {}),
    },
  };
}
