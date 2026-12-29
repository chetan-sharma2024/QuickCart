import type http from 'node:http';
import mongoose from 'mongoose';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import {
  DELIVERY_PARTNERS_ROOM,
  buildSocketAckError,
  buildSocketAckSuccess,
  buildTrackingRoom,
  resolveCorrelationId,
  type AccessRevokedEventPayload,
  type AccessRevokedReason,
  type ApiErrorCode,
  type AssignmentRevokedEventPayload,
  type AssignmentTakenEventPayload,
  type ChatMessageDto,
  type CourierLocationUpdatedEventPayload,
  type DriverLocationUpdateAckData,
  type DriverLocationUpdatePayload,
  type JoinOrderRoomAckData,
  type NewDeliveryRequestEventPayload,
  type OrderStatusUpdatedEventPayload,
  type SocketAckEnvelope,
  type SocketChatReadUpdatedPayload,
  type SocketChatSendPayload,
  type SocketHeartbeatAckData,
  type SocketNotificationCreatedPayload,
  type SubscribeTrackingAckData,
  type SubscribeTrackingInput,
  type TrackingStaleEventPayload,
  type UserRole,
  type UserStatus,
  type ValidatedRealtimeEnv,
} from '@quickcart/contracts';
import {
  RealtimeDomainError,
  authenticateSocketConnectionService,
  authorizeJoinOrderRoomService,
  authorizeSubscribeTrackingService,
  evaluateCourierClaimEligibility,
  isSocketOriginAllowed,
  isTrackingLocationStale,
  processDriverLocationUpdateService,
  processSocketChatSendService,
  processSocketHeartbeatService,
  resolveSocketKeyMaterial,
  revalidateConnectedSocketSessionService,
  type ChatServiceStores,
  type GpsValidationPolicy,
  type LastAcceptedLocationMeta,
  type RateLimiter,
  type RealtimeAuthStores,
} from '@quickcart/domain';
import {
  findDeliveryAssignmentByIdLean,
  findOrderByIdLean,
  getStoreSettingsLean,
} from '@quickcart/persistence';
import type { RealtimeLogger } from './logger.js';

export interface ClientToServerEvents {
  heartbeat: (
    payload: Record<string, never>,
    callback?: (response: SocketAckEnvelope<SocketHeartbeatAckData>) => void,
  ) => void;
  'join-order-room': (
    payload: { orderId: string; assignmentId: string },
    callback?: (response: SocketAckEnvelope<JoinOrderRoomAckData>) => void,
  ) => void;
  'subscribe-tracking': (
    payload: SubscribeTrackingInput,
    callback?: (response: SocketAckEnvelope<SubscribeTrackingAckData>) => void,
  ) => void;
  'driver-location-update': (
    payload: DriverLocationUpdatePayload,
    callback?: (response: SocketAckEnvelope<DriverLocationUpdateAckData>) => void,
  ) => void;
  'send-chat-message': (
    payload: SocketChatSendPayload,
    callback?: (response: SocketAckEnvelope<ChatMessageDto>) => void,
  ) => void;
}

export interface ServerToClientEvents {
  'order-status-updated': (payload: OrderStatusUpdatedEventPayload) => void;
  'access-revoked': (payload: AccessRevokedEventPayload) => void;
  'new-delivery-request': (payload: NewDeliveryRequestEventPayload) => void;
  'assignment-taken': (payload: AssignmentTakenEventPayload) => void;
  'assignment-revoked': (payload: AssignmentRevokedEventPayload) => void;
  'courier-location-updated': (payload: CourierLocationUpdatedEventPayload) => void;
  'tracking-stale': (payload: TrackingStaleEventPayload) => void;
  'receive-chat-message': (payload: ChatMessageDto) => void;
  'chat-read-updated': (payload: SocketChatReadUpdatedPayload) => void;
  'notification-created': (payload: SocketNotificationCreatedPayload) => void;
}

export interface InterServerEvents {
  readonly __quickcartReserved?: never;
}

export interface QuickCartSocketData {
  userId: string;
  sessionId: string;
  sessionVersion: number;
  role: UserRole;
  status: UserStatus;
  authorizedRooms: string[];
  tokenExpiresAtMs: number;
  revoked: boolean;
  streamEpochByAssignment: Record<string, string>;
}

export type QuickCartSocketIOServer = SocketIOServer<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  QuickCartSocketData
>;

type QuickCartSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  QuickCartSocketData
>;

export interface AttachSocketRuntimeOptions {
  httpServer: http.Server;
  env: ValidatedRealtimeEnv;
  logger: RealtimeLogger;
  authStores?: Partial<RealtimeAuthStores>;
  chatStores?: Partial<ChatServiceStores>;
  rateLimiter?: RateLimiter;
  nowFn?: () => Date;
  requireOriginHeader?: boolean;
  gpsPolicy?: GpsValidationPolicy;
}

export interface SocketRuntimeHandle {
  readonly io: QuickCartSocketIOServer;
  revalidateConnectedSockets(): Promise<number>;
  sweepStaleTrackingRooms(): Promise<number>;
  start(): void;
  stop(): Promise<void>;
}

const SESSION_REVOCATION_CODES = new Set<ApiErrorCode>([
  'TOKEN_EXPIRED',
  'SESSION_REVOKED',
  'ACCOUNT_SUSPENDED',
  'ACCOUNT_NOT_ACTIVE',
  'INVALID_SOCKET_TOKEN',
]);

const HANDLED_CLIENT_EVENTS = new Set<string>([
  'heartbeat',
  'join-order-room',
  'subscribe-tracking',
  'driver-location-update',
  'send-chat-message',
]);

function mapErrorCodeToRevocationReason(code: ApiErrorCode): AccessRevokedReason {
  switch (code) {
    case 'TOKEN_EXPIRED':
      return 'token_expired';
    case 'ACCOUNT_SUSPENDED':
      return 'account_suspended';
    case 'ACCOUNT_NOT_ACTIVE':
      return 'account_not_active';
    default:
      return 'session_revoked';
  }
}

function toSafeAckError(
  error: unknown,
  correlationId: string,
): { code: ApiErrorCode; message: string; envelope: SocketAckEnvelope<never> } {
  if (error instanceof RealtimeDomainError) {
    return {
      code: error.code,
      message: error.message,
      envelope: buildSocketAckError(error.code, error.message, correlationId, error.details),
    };
  }
  return {
    code: 'INTERNAL_ERROR',
    message: 'Socket command could not be processed.',
    envelope: buildSocketAckError(
      'INTERNAL_ERROR',
      'Socket command could not be processed.',
      correlationId,
    ),
  };
}

export function attachSocketRuntime(options: AttachSocketRuntimeOptions): SocketRuntimeHandle {
  const { env, logger } = options;
  const nowFn = options.nowFn ?? (() => new Date());
  const verifyKey = resolveSocketKeyMaterial(
    env.SOCKET_TOKEN_VERIFY_KEY,
    env.ENVIRONMENT,
    'SOCKET_TOKEN_VERIFY_KEY',
  );
  const requireOriginHeader =
    options.requireOriginHeader ??
    (env.ENVIRONMENT === 'staging' || env.ENVIRONMENT === 'production');

  const gpsPolicy: GpsValidationPolicy = options.gpsPolicy ?? {
    maxAccuracyMeters: env.GPS_MAX_ACCURACY_METERS,
    maxFutureSkewSeconds: env.GPS_MAX_FUTURE_SKEW_SECONDS,
    maxAgeSeconds: env.GPS_MAX_AGE_SECONDS,
    minRateLimitMs: env.GPS_MIN_RATE_LIMIT_MS,
    minDistanceMeters: env.GPS_MIN_DISTANCE_METERS,
    targetIntervalMs: env.GPS_TARGET_INTERVAL_MS,
  };

  const lastAcceptedByAssignment = new Map<string, LastAcceptedLocationMeta>();
  const staleNotifiedAssignments = new Set<string>();

  const io: QuickCartSocketIOServer = new SocketIOServer(options.httpServer, {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    allowRequest: (req, callback) => {
      const originHeader = req.headers.origin;
      const allowed = isSocketOriginAllowed(originHeader, env.SOCKET_ALLOWED_ORIGINS, {
        requireOriginHeader,
      });
      if (!allowed) {
        logger.warn('Rejected socket handshake due to disallowed origin', {
          transport: req.headers.upgrade ? 'websocket' : 'polling',
        });
        callback('ORIGIN_NOT_ALLOWED', false);
        return;
      }
      callback(null, true);
    },
    cors: {
      origin: (origin, callback) => {
        const allowed = isSocketOriginAllowed(origin, env.SOCKET_ALLOWED_ORIGINS, {
          requireOriginHeader,
        });
        if (!allowed) {
          callback(new Error('ORIGIN_NOT_ALLOWED'), false);
          return;
        }
        callback(null, true);
      },
      credentials: true,
    },
  });

  const evictAndDisconnectSocket = async (
    socket: QuickCartSocket,
    reason: AccessRevokedReason,
  ): Promise<void> => {
    if (socket.data.revoked) {
      return;
    }
    socket.data.revoked = true;

    const payload: AccessRevokedEventPayload = {
      reason,
      scope: 'session',
      emittedAt: nowFn().toISOString(),
    };

    const roomsToLeave = Array.from(socket.rooms).filter((room) => room !== socket.id);
    for (const room of roomsToLeave) {
      await socket.leave(room);
    }

    socket.emit('access-revoked', payload);

    const disconnectTimer = setTimeout(() => {
      if (socket.connected) {
        socket.disconnect(true);
      }
    }, 25);
    disconnectTimer.unref();
  };

  io.use((socket, next) => {
    const authPayload = socket.handshake.auth as { token?: unknown } | undefined;
    const rawToken = authPayload?.token;

    void authenticateSocketConnectionService({
      rawToken,
      verifyKey,
      now: nowFn(),
      stores: options.authStores,
    })
      .then((verified) => {
        socket.data = {
          userId: verified.userId,
          sessionId: verified.sessionId,
          sessionVersion: verified.sessionVersion,
          role: verified.role,
          status: verified.status,
          authorizedRooms: verified.authorizedRooms,
          tokenExpiresAtMs: verified.tokenExpiresAtMs,
          revoked: false,
          streamEpochByAssignment: {},
        };
        next();
      })
      .catch((error: unknown) => {
        const code = error instanceof RealtimeDomainError ? error.code : 'INVALID_SOCKET_TOKEN';
        logger.warn('Rejected unauthenticated socket handshake', { code });
        const clientError = new Error(code);
        next(clientError);
      });
  });

  const syncDeliveryOfferRoomMembership = async (
    socket: QuickCartSocket,
    eligible: boolean,
  ): Promise<void> => {
    if (socket.data.role !== 'delivery' || socket.data.revoked) {
      return;
    }
    if (eligible) {
      if (!socket.rooms.has(DELIVERY_PARTNERS_ROOM)) {
        await socket.join(DELIVERY_PARTNERS_ROOM);
      }
    } else if (socket.rooms.has(DELIVERY_PARTNERS_ROOM)) {
      await socket.leave(DELIVERY_PARTNERS_ROOM);
    }
  };

  io.on('connection', (socket) => {
    for (const room of socket.data.authorizedRooms) {
      void socket.join(room);
    }

    socket.on('heartbeat', (payload, callback) => {
      const correlationId = resolveCorrelationId(undefined);
      if (socket.data.revoked) {
        callback?.(
          buildSocketAckError('SESSION_REVOKED', 'Session has been revoked.', correlationId),
        );
        return;
      }

      void processSocketHeartbeatService({
        socketIdentity: socket.data,
        rawPayload: payload,
        now: nowFn(),
        rateLimiter: options.rateLimiter,
        stores: options.authStores,
      })
        .then(async (ackData) => {
          await syncDeliveryOfferRoomMembership(socket, ackData.eligibleToClaim);
          callback?.(buildSocketAckSuccess(ackData, correlationId));
        })
        .catch((error: unknown) => {
          const safe = toSafeAckError(error, correlationId);
          callback?.(safe.envelope);
          if (SESSION_REVOCATION_CODES.has(safe.code)) {
            void evictAndDisconnectSocket(socket, mapErrorCodeToRevocationReason(safe.code));
          }
        });
    });

    socket.on('join-order-room', (payload, callback) => {
      const correlationId = resolveCorrelationId(undefined);
      if (socket.data.revoked) {
        callback?.(
          buildSocketAckError('SESSION_REVOKED', 'Session has been revoked.', correlationId),
        );
        return;
      }

      void authorizeJoinOrderRoomService({
        socketIdentity: socket.data,
        rawPayload: payload,
        now: nowFn(),
        stores: options.authStores,
      })
        .then(async (ackData) => {
          await socket.join(ackData.room);
          if (ackData.trackingEpoch) {
            socket.data.streamEpochByAssignment[ackData.assignmentId] = ackData.trackingEpoch;
          }
          callback?.(buildSocketAckSuccess(ackData, correlationId));
        })
        .catch((error: unknown) => {
          const safe = toSafeAckError(error, correlationId);
          callback?.(safe.envelope);
          if (SESSION_REVOCATION_CODES.has(safe.code)) {
            void evictAndDisconnectSocket(socket, mapErrorCodeToRevocationReason(safe.code));
          }
        });
    });

    socket.on('subscribe-tracking', (payload, callback) => {
      const correlationId = resolveCorrelationId(undefined);
      if (socket.data.revoked) {
        callback?.(
          buildSocketAckError('SESSION_REVOKED', 'Session has been revoked.', correlationId),
        );
        return;
      }

      void authorizeSubscribeTrackingService({
        socketIdentity: socket.data,
        rawPayload: payload,
        now: nowFn(),
        stores: options.authStores,
      })
        .then(async (ackData) => {
          await socket.join(ackData.room);
          callback?.(buildSocketAckSuccess(ackData, correlationId));
        })
        .catch((error: unknown) => {
          const safe = toSafeAckError(error, correlationId);
          callback?.(safe.envelope);
          if (SESSION_REVOCATION_CODES.has(safe.code)) {
            void evictAndDisconnectSocket(socket, mapErrorCodeToRevocationReason(safe.code));
          }
        });
    });

    socket.on('driver-location-update', (payload, callback) => {
      const correlationId = resolveCorrelationId(undefined);
      if (socket.data.revoked) {
        callback?.(
          buildSocketAckError('SESSION_REVOKED', 'Session has been revoked.', correlationId),
        );
        return;
      }

      const rawIdValue =
        payload && typeof payload === 'object' && 'assignmentId' in payload
          ? (payload as { assignmentId?: unknown }).assignmentId
          : undefined;
      const rawAssignmentId = typeof rawIdValue === 'string' ? rawIdValue : '';
      const expectedStreamEpoch = socket.data.streamEpochByAssignment[rawAssignmentId] ?? null;
      const lastAccepted = lastAcceptedByAssignment.get(rawAssignmentId) ?? null;

      void processDriverLocationUpdateService({
        socketIdentity: socket.data,
        rawPayload: payload,
        expectedStreamEpoch,
        lastAccepted,
        policy: gpsPolicy,
        now: nowFn(),
        stores: options.authStores,
      })
        .then((result) => {
          lastAcceptedByAssignment.set(result.broadcast.assignmentId, result.acceptedLocation);
          staleNotifiedAssignments.delete(result.broadcast.assignmentId);
          io.to(result.trackingRoom).emit('courier-location-updated', result.broadcast);
          callback?.(buildSocketAckSuccess(result.ack, correlationId));
        })
        .catch((error: unknown) => {
          const safe = toSafeAckError(error, correlationId);
          callback?.(safe.envelope);
          if (SESSION_REVOCATION_CODES.has(safe.code)) {
            void evictAndDisconnectSocket(socket, mapErrorCodeToRevocationReason(safe.code));
          }
        });
    });

    socket.on('send-chat-message', (payload, callback) => {
      const correlationId = resolveCorrelationId(undefined);
      if (socket.data.revoked) {
        callback?.(
          buildSocketAckError('SESSION_REVOKED', 'Session has been revoked.', correlationId),
        );
        return;
      }

      void processSocketChatSendService({
        socketIdentity: socket.data,
        rawPayload: payload,
        now: nowFn(),
        stores: options.authStores,
        chatOptions: {
          retentionDays: env.CHAT_RETENTION_DAYS,
          rateLimitMaxMessages: env.CHAT_RATE_LIMIT_MAX_MESSAGES,
          rateLimitWindowMs: env.CHAT_RATE_LIMIT_WINDOW_MS,
          correlationId,
          ...(options.rateLimiter ? { rateLimiter: options.rateLimiter } : {}),
          ...(options.chatStores ? { stores: options.chatStores } : {}),
        },
      })
        .then((result) => {
          if (!result.isReplay && result.rooms.length > 0) {
            io.to(result.rooms).emit('receive-chat-message', result.broadcast);
          }
          callback?.(buildSocketAckSuccess(result.ack, correlationId));
        })
        .catch((error: unknown) => {
          const safe = toSafeAckError(error, correlationId);
          callback?.(safe.envelope);
          if (SESSION_REVOCATION_CODES.has(safe.code)) {
            void evictAndDisconnectSocket(socket, mapErrorCodeToRevocationReason(safe.code));
          }
        });
    });

    socket.onAny((eventName: string, ...args: unknown[]) => {
      if (HANDLED_CLIENT_EVENTS.has(eventName)) {
        return;
      }
      const maybeAck = args.length > 0 ? args[args.length - 1] : undefined;
      if (typeof maybeAck === 'function') {
        const ackFn = maybeAck as (envelope: SocketAckEnvelope<never>) => void;
        ackFn(
          buildSocketAckError(
            'FORBIDDEN',
            `Socket event "${eventName}" is not an active Socket.io event.`,
            resolveCorrelationId(undefined),
          ),
        );
      }
    });
  });

  const revalidateConnectedSockets = async (): Promise<number> => {
    const sockets = Array.from(io.of('/').sockets.values());
    let evictedCount = 0;

    for (const socket of sockets) {
      if (socket.data.revoked) {
        continue;
      }
      let validity: Awaited<ReturnType<typeof revalidateConnectedSocketSessionService>>;
      try {
        validity = await revalidateConnectedSocketSessionService({
          userId: socket.data.userId,
          sessionId: socket.data.sessionId,
          claimSessionVersion: socket.data.sessionVersion,
          claimRole: socket.data.role,
          tokenExpiresAtMs: socket.data.tokenExpiresAtMs,
          now: nowFn(),
          stores: options.authStores,
        });
      } catch (error: unknown) {
        logger.warn('Skipped socket session revalidation due to transient error', {
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }

      if (!validity.valid) {
        evictedCount += 1;
        await evictAndDisconnectSocket(socket, validity.reason);
      } else if (validity.user && socket.data.role === 'delivery') {
        await syncDeliveryOfferRoomMembership(
          socket,
          evaluateCourierClaimEligibility(validity.user),
        );
      }
    }

    return evictedCount;
  };

  const findAssignmentForStaleCheck = async (assignmentId: string) => {
    if (options.authStores?.findAssignmentById) {
      return options.authStores.findAssignmentById(assignmentId);
    }
    if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
      return findDeliveryAssignmentByIdLean(assignmentId);
    }
    return null;
  };

  const findOrderForStaleCheck = async (orderId: string) => {
    if (options.authStores?.findOrderById) {
      return options.authStores.findOrderById(orderId);
    }
    if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
      return findOrderByIdLean(orderId);
    }
    return null;
  };

  const findStoreSettingsForStaleCheck = async () => {
    if (options.authStores?.getStoreSettings) {
      return options.authStores.getStoreSettings();
    }
    if (mongoose.connection.readyState === mongoose.ConnectionStates.connected) {
      return getStoreSettingsLean();
    }
    return null;
  };

  const sweepStaleTrackingRooms = async (): Promise<number> => {
    const roomNames = Array.from(io.of('/').adapter.rooms.keys());
    const trackingRooms = roomNames.filter((name) => /^tracking:[0-9a-fA-F]{24}$/.test(name));
    if (trackingRooms.length === 0) {
      return 0;
    }

    const now = nowFn();
    const settings = await findStoreSettingsForStaleCheck().catch(() => null);
    const staleLocationSeconds = settings?.staleLocationSeconds ?? 30;
    let emittedCount = 0;

    for (const roomName of trackingRooms) {
      const assignmentId = roomName.slice('tracking:'.length);
      const assignment = await findAssignmentForStaleCheck(assignmentId).catch(() => null);
      if (!assignment) {
        continue;
      }

      const order = await findOrderForStaleCheck(assignment.orderId.toHexString()).catch(
        () => null,
      );
      if (!order) {
        continue;
      }

      if (
        order.orderStatus === 'DeliveryFailed' ||
        order.orderStatus === 'Delivered' ||
        order.orderStatus === 'Cancelled' ||
        !assignment.isActive
      ) {
        staleNotifiedAssignments.delete(assignmentId);
        lastAcceptedByAssignment.delete(assignmentId);
        io.to(buildTrackingRoom(assignmentId)).emit('tracking-stale', {
          assignmentId,
          reason: `Tracking ended because order is "${order.orderStatus}".`,
          status: 'ended',
        });
        const roomSockets = await io.in(roomName).fetchSockets();
        for (const sock of roomSockets) {
          sock.leave(roomName);
        }
        emittedCount += 1;
        continue;
      }

      const memoryLastAccepted = lastAcceptedByAssignment.get(assignmentId);
      const lastAcceptedAt =
        assignment.latestLocation?.acceptedAt ?? memoryLastAccepted?.acceptedAt ?? null;

      const stale = isTrackingLocationStale({
        orderStatus: order.orderStatus,
        assignmentStatus: assignment.status,
        assignmentIsActive: assignment.isActive,
        lastAcceptedAt,
        startedAt: assignment.startedAt,
        staleLocationSeconds,
        now,
      });

      if (stale && !staleNotifiedAssignments.has(assignmentId)) {
        staleNotifiedAssignments.add(assignmentId);
        io.to(roomName).emit('tracking-stale', {
          assignmentId,
          reason: `No live courier GPS update received in the last ${staleLocationSeconds}s.`,
          status: 'stale',
        });
        emittedCount += 1;
      }
    }

    return emittedCount;
  };

  let sessionCheckTimer: ReturnType<typeof setInterval> | null = null;
  let staleCheckTimer: ReturnType<typeof setInterval> | null = null;

  const start = (): void => {
    if (sessionCheckTimer === null) {
      sessionCheckTimer = setInterval(() => {
        void revalidateConnectedSockets().catch((error: unknown) => {
          logger.warn('Periodic socket session revalidation sweep failed', {
            reason: error instanceof Error ? error.name : 'UnknownError',
          });
        });
      }, env.SOCKET_SESSION_CHECK_INTERVAL_MS);
      sessionCheckTimer.unref();
    }

    if (staleCheckTimer === null) {
      staleCheckTimer = setInterval(() => {
        void sweepStaleTrackingRooms().catch((error: unknown) => {
          logger.warn('Periodic GPS stale tracking sweep failed', {
            reason: error instanceof Error ? error.name : 'UnknownError',
          });
        });
      }, env.GPS_STALE_CHECK_INTERVAL_MS);
      staleCheckTimer.unref();
    }
  };

  const stop = (): Promise<void> => {
    if (sessionCheckTimer !== null) {
      clearInterval(sessionCheckTimer);
      sessionCheckTimer = null;
    }
    if (staleCheckTimer !== null) {
      clearInterval(staleCheckTimer);
      staleCheckTimer = null;
    }
    return Promise.resolve();
  };

  return {
    io,
    revalidateConnectedSockets,
    sweepStaleTrackingRooms,
    start,
    stop,
  };
}
