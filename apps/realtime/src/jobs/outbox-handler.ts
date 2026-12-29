import mongoose from 'mongoose';
import {
  DELIVERY_PARTNERS_ROOM,
  buildAssignmentRoom,
  buildTrackingRoom,
  buildUserRoom,
  type AccessRevokedEventPayload,
} from '@quickcart/contracts';
import {
  evaluateCourierClaimEligibility,
  mapOutboxEventToSocketDispatch,
  type EventOutboxHandler,
  type RealtimeAuthStores,
  type SocketIdentitySnapshot,
} from '@quickcart/domain';
import { findUserByIdLean, isUserOnline, type UserRecord } from '@quickcart/persistence';
import type { RealtimeLogger } from '../logger.js';
import type { QuickCartSocketIOServer } from '../socket-runtime.js';

export interface OutboxDispatchHandlerOptions {
  io: QuickCartSocketIOServer;
  logger: RealtimeLogger;
  nowFn?: () => Date;
  authStores?: Partial<RealtimeAuthStores>;
  heartbeatCutoffSeconds?: number;
}

function toEligibilityInput(raw: UserRecord | SocketIdentitySnapshot): {
  snapshot: SocketIdentitySnapshot;
  lastSeenAt: Date | null;
} {
  if ('userId' in raw) {
    return { snapshot: raw, lastSeenAt: null };
  }
  return {
    snapshot: {
      userId: raw._id.toHexString(),
      role: raw.role,
      status: raw.status,
      isAvailable: raw.isAvailable,
      activeOrderId: raw.activeOrderId,
      activeAssignmentId: raw.activeAssignmentId,
      sessionVersion: raw.sessionVersion,
    },
    lastSeenAt: raw.lastSeenAt,
  };
}

/**
 * Stage 10+11+12 in-process `EventOutbox` -> Socket.io publisher.
 * - Converts order status events into `order-status-updated` on user/assignment/admin rooms.
 * - Synchronizes `role:delivery_partners` before delivering `new-delivery-request`.
 * - Evicts former couriers from `assignment:{id}` and `tracking:{id}` and emits `access-revoked`
 *   on pre-pickup revocation or failed delivery (`assignment_failed`).
 * - Broadcasts `tracking-stale` (`ended`) and empties `tracking:{id}` whenever delivery fails or completes.
 */
export function createRealtimeOutboxHandler(
  options: OutboxDispatchHandlerOptions,
): EventOutboxHandler {
  const nowFn = options.nowFn ?? (() => new Date());
  const cutoffSeconds = options.heartbeatCutoffSeconds ?? 90;

  const lookupUser = async (
    userId: string,
  ): Promise<UserRecord | SocketIdentitySnapshot | null> => {
    if (options.authStores?.findUserById) {
      return options.authStores.findUserById(userId);
    }
    if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
      return findUserByIdLean(userId);
    }
    return null;
  };

  const evictUserFromAssignmentAndTracking = async (params: {
    userId: string;
    assignmentId: string;
    orderId: string;
    reason: 'assignment_revoked' | 'assignment_failed' | 'assignment_completed';
    now: Date;
  }): Promise<void> => {
    const assignmentRoom = buildAssignmentRoom(params.assignmentId);
    const trackingRoom = buildTrackingRoom(params.assignmentId);
    const userRoom = buildUserRoom(params.userId);
    const userSockets = await options.io.in(userRoom).fetchSockets();
    for (const sock of userSockets) {
      sock.leave(assignmentRoom);
      sock.leave(trackingRoom);
      if (sock.data?.streamEpochByAssignment) {
        delete sock.data.streamEpochByAssignment[params.assignmentId];
      }
    }
    const accessRevokedPayload: AccessRevokedEventPayload = {
      reason: params.reason,
      scope: 'assignment',
      orderId: params.orderId,
      assignmentId: params.assignmentId,
      emittedAt: params.now.toISOString(),
    };
    options.io.to(userRoom).emit('access-revoked', accessRevokedPayload);
  };

  const stopTrackingRoomBroadcast = async (params: {
    assignmentId: string;
    reason: string;
    status: 'stale' | 'inactive' | 'ended';
  }): Promise<void> => {
    const trackingRoom = buildTrackingRoom(params.assignmentId);
    options.io.to(trackingRoom).emit('tracking-stale', {
      assignmentId: params.assignmentId,
      reason: params.reason,
      status: params.status,
    });
    const trackingSockets = await options.io.in(trackingRoom).fetchSockets();
    for (const sock of trackingSockets) {
      sock.leave(trackingRoom);
    }
  };

  return async (event) => {
    const now = nowFn();
    const mapped = mapOutboxEventToSocketDispatch(event, now);
    if (mapped.kind === 'ignore') {
      return;
    }

    const { dispatch } = mapped;
    if (dispatch.rooms.length === 0) {
      return;
    }

    if (dispatch.eventName === 'new-delivery-request') {
      const roomSockets = await options.io.in(DELIVERY_PARTNERS_ROOM).fetchSockets();
      for (const sock of roomSockets) {
        if (sock.data.revoked || sock.data.role !== 'delivery') {
          sock.leave(DELIVERY_PARTNERS_ROOM);
          continue;
        }
        const liveUser = await lookupUser(sock.data.userId).catch(() => null);
        if (!liveUser) {
          continue;
        }
        const { snapshot, lastSeenAt } = toEligibilityInput(liveUser);
        const claimEligible = evaluateCourierClaimEligibility(snapshot);
        const onlineOk =
          lastSeenAt === null
            ? true
            : isUserOnline(lastSeenAt, snapshot.status, now, cutoffSeconds);
        if (!claimEligible || !onlineOk) {
          sock.leave(DELIVERY_PARTNERS_ROOM);
        }
      }

      options.io.to(DELIVERY_PARTNERS_ROOM).emit('new-delivery-request', dispatch.payload);
      options.logger.info('Broadcast Stage 11 delivery offer to eligible couriers', {
        eventId: dispatch.payload.eventId,
        assignmentId: dispatch.payload.id,
        orderId: dispatch.payload.orderId,
      });
      return;
    }

    if (dispatch.eventName === 'assignment-taken') {
      options.io.to(dispatch.rooms).emit('assignment-taken', dispatch.payload);
      options.logger.info('Broadcast Stage 11 assignment-taken update', {
        eventId: dispatch.payload.eventId,
        assignmentId: dispatch.payload.assignmentId,
        orderId: dispatch.payload.orderId,
      });
      return;
    }

    if (dispatch.eventName === 'assignment-revoked') {
      if (dispatch.evictAssignmentAccess) {
        await evictUserFromAssignmentAndTracking({
          userId: dispatch.evictAssignmentAccess.userId,
          assignmentId: dispatch.evictAssignmentAccess.assignmentId,
          orderId: dispatch.evictAssignmentAccess.orderId,
          reason: 'assignment_revoked',
          now,
        });
      }

      await stopTrackingRoomBroadcast({
        assignmentId: dispatch.payload.assignmentId,
        reason: dispatch.payload.reason,
        status: 'inactive',
      });

      options.io.to(dispatch.rooms).emit('assignment-revoked', dispatch.payload);
      options.logger.info('Published Stage 11 assignment revocation event', {
        eventId: dispatch.payload.eventId,
        assignmentId: dispatch.payload.assignmentId,
        orderId: dispatch.payload.orderId,
      });
      return;
    }

    if (dispatch.eventName === 'receive-chat-message') {
      options.io.to(dispatch.rooms).emit('receive-chat-message', dispatch.payload);
      options.logger.info('Published Stage 13 chat message event', {
        assignmentId: dispatch.payload.assignmentId,
        messageId: dispatch.payload.id,
        roomCount: dispatch.rooms.length,
      });
      return;
    }

    if (dispatch.eventName === 'chat-read-updated') {
      options.io.to(dispatch.rooms).emit('chat-read-updated', dispatch.payload);
      options.logger.info('Published Stage 13 chat read cursor event', {
        assignmentId: dispatch.payload.assignmentId,
        lastReadMessageId: dispatch.payload.lastReadMessageId,
        roomCount: dispatch.rooms.length,
      });
      return;
    }

    if (dispatch.eventName === 'notification-created') {
      options.io.to(dispatch.rooms).emit('notification-created', dispatch.payload);
      options.logger.info('Published Stage 15 persistent notification event', {
        eventId: dispatch.payload.eventId,
        notificationId: dispatch.payload.notificationId,
        type: dispatch.payload.type,
        roomCount: dispatch.rooms.length,
      });
      return;
    }

    if (dispatch.evictCourierAssignmentAccess) {
      await evictUserFromAssignmentAndTracking({
        userId: dispatch.evictCourierAssignmentAccess.userId,
        assignmentId: dispatch.evictCourierAssignmentAccess.assignmentId,
        orderId: dispatch.evictCourierAssignmentAccess.orderId,
        reason: dispatch.evictCourierAssignmentAccess.reason,
        now,
      });
    }

    if (dispatch.stopTrackingAssignment) {
      await stopTrackingRoomBroadcast({
        assignmentId: dispatch.stopTrackingAssignment.assignmentId,
        reason: dispatch.stopTrackingAssignment.reason,
        status: dispatch.stopTrackingAssignment.status,
      });
    }

    options.io.to(dispatch.rooms).emit('order-status-updated', dispatch.payload);
    options.logger.info('Published order outbox event to authorized rooms', {
      eventId: dispatch.payload.eventId,
      orderId: dispatch.payload.orderId,
      status: dispatch.payload.status,
      version: dispatch.payload.version,
      roomCount: dispatch.rooms.length,
    });
  };
}
