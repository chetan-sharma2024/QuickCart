import crypto from 'node:crypto';
import {
  CHAT_ACTIVE_ORDER_STATUSES,
  CourierLocationUpdatedEventPayloadSchema,
  DEFAULT_SOCKET_TOKEN_TTL_SECONDS,
  DriverLocationUpdateAckDataSchema,
  DriverLocationUpdatePayloadSchema,
  JoinOrderRoomAckDataSchema,
  JoinOrderRoomInputSchema,
  ObjectIdSchema,
  SOCKET_HEARTBEAT_WRITE_THROTTLE_MS,
  SocketChatSendPayloadSchema,
  SocketHeartbeatAckDataSchema,
  SocketHeartbeatInputSchema,
  SocketTokenResponseDtoSchema,
  SubscribeTrackingAckDataSchema,
  SubscribeTrackingInputSchema,
  buildTrackingRoom,
  type ChatMessageDto,
  type CourierLocationUpdatedEventPayload,
  type DriverLocationUpdateAckData,
  type JoinOrderRoomAckData,
  type OrderStatus,
  type SocketHeartbeatAckData,
  type SocketTokenClaims,
  type SocketTokenResponseDto,
  type SubscribeTrackingAckData,
  type UserRole,
  type UserStatus,
} from '@quickcart/contracts';
import mongoose, { Types } from 'mongoose';
import {
  findDeliveryAssignmentByIdLean,
  findOrderByIdLean,
  findUserByIdLean,
  findUserSessionBySessionIdLean,
  getStoreSettingsLean,
  touchUserLastSeenThrottled,
  touchUserSessionLastSeenThrottled,
  upsertDeliveryLocationConditionalAtomic,
  type AssignmentLatestLocationRecord,
  type DeliveryAssignmentRecord,
  type OrderRecord,
  type StoreSettingsAttrs,
  type UserRecord,
  type UserSessionRecord,
} from '@quickcart/persistence';
import { ChatDomainError } from '../chat/errors.js';
import { sendChatMessageService, type ChatPolicyOptions } from '../chat/service.js';
import {
  evaluateDriverLocationSample,
  evaluateOrderTrackingViewerAccess,
  type GpsValidationPolicy,
  type LastAcceptedLocationMeta,
} from '../dispatch/tracking-rules.js';
import {
  createInMemorySlidingWindowRateLimiter,
  type RateLimiter,
} from '../identity/rate-limit.js';
import { validateActiveSessionFromDb, type VerifiedSessionUser } from '../identity/service.js';
import { RealtimeDomainError } from './errors.js';
import {
  computeAuthorizedSocketBaseRooms,
  evaluateConnectedSocketSessionValidity,
  evaluateCourierClaimEligibility,
  resolveOrderRoomParticipants,
  type SocketIdentitySnapshot,
  type SocketSessionSnapshot,
  type SocketSessionValidityResult,
} from './rules.js';
import { mintSocketToken, verifySocketTokenClaims } from './tokens.js';

export interface RealtimeAuthStores {
  findUserById: (userId: string) => Promise<UserRecord | SocketIdentitySnapshot | null>;
  findSessionById: (sessionId: string) => Promise<UserSessionRecord | SocketSessionSnapshot | null>;
  findOrderById: (orderId: string) => Promise<OrderRecord | null>;
  findAssignmentById?: (assignmentId: string) => Promise<DeliveryAssignmentRecord | null>;
  getStoreSettings?: () => Promise<StoreSettingsAttrs | null>;
  upsertDeliveryLocation?: (input: {
    assignmentId: Types.ObjectId;
    courierId: Types.ObjectId;
    location: AssignmentLatestLocationRecord;
  }) => Promise<DeliveryAssignmentRecord | null>;
  touchUserLastSeen: (userId: string, now: Date, minIntervalMs: number) => Promise<boolean>;
  touchSessionLastSeen: (sessionId: string, now: Date, minIntervalMs: number) => Promise<boolean>;
  /**
   * Stage 11+ dispatch verification hook. Fails closed unless assignment access can be proven.
   */
  verifyAssignmentAccess?: (input: {
    order: OrderRecord;
    assignmentId: string;
    actorUserId: string;
    actorRole: UserRole;
  }) => Promise<boolean>;
}

const DEFAULT_REALTIME_STORES: RealtimeAuthStores = {
  findUserById: (userId) => findUserByIdLean(userId),
  findSessionById: (sessionId) => findUserSessionBySessionIdLean(sessionId),
  findOrderById: (orderId) => findOrderByIdLean(orderId),
  findAssignmentById: (assignmentId) =>
    mongoose.connection.readyState === mongoose.ConnectionStates.connected
      ? findDeliveryAssignmentByIdLean(assignmentId)
      : Promise.resolve(null),
  getStoreSettings: () =>
    mongoose.connection.readyState === mongoose.ConnectionStates.connected
      ? getStoreSettingsLean()
      : Promise.resolve(null),
  upsertDeliveryLocation: (input) =>
    mongoose.connection.readyState === mongoose.ConnectionStates.connected
      ? upsertDeliveryLocationConditionalAtomic(input)
      : Promise.resolve(null),
  touchUserLastSeen: (userId, now, minIntervalMs) =>
    touchUserLastSeenThrottled(userId, now, minIntervalMs),
  touchSessionLastSeen: (sessionId, now, minIntervalMs) =>
    touchUserSessionLastSeenThrottled(sessionId, now, minIntervalMs),
  verifyAssignmentAccess: async ({ order, assignmentId, actorUserId, actorRole }) => {
    if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
      return false;
    }
    const assignment = await findDeliveryAssignmentByIdLean(assignmentId);
    if (!assignment) {
      return false;
    }
    if (
      !assignment.isActive ||
      assignment.status !== 'Assigned' ||
      !assignment.orderId.equals(order._id) ||
      !order.currentAssignmentId?.equals(assignment._id)
    ) {
      return false;
    }
    if (actorRole === 'customer') {
      return order.customerId.toHexString() === actorUserId;
    }
    if (actorRole === 'delivery') {
      return (
        assignment.assignedTo?.toHexString() === actorUserId &&
        order.deliveryPartnerId?.toHexString() === actorUserId
      );
    }
    return false;
  },
};

const defaultSocketRateLimiter = createInMemorySlidingWindowRateLimiter();

function toSocketIdentitySnapshot(
  user: UserRecord | SocketIdentitySnapshot | null,
): SocketIdentitySnapshot | null {
  if (!user) {
    return null;
  }
  const userId =
    'userId' in user
      ? user.userId
      : typeof user._id === 'string'
        ? user._id
        : user._id.toHexString();
  return {
    userId,
    role: user.role,
    status: user.status,
    isAvailable: user.isAvailable,
    activeOrderId: user.activeOrderId,
    activeAssignmentId: user.activeAssignmentId,
    sessionVersion: user.sessionVersion,
  };
}

export async function issueSocketTokenService(input: {
  session: Pick<VerifiedSessionUser, 'userId' | 'sessionId' | 'sessionVersion' | 'role' | 'status'>;
  signingKey: string;
  ttlSeconds?: number;
  now?: Date;
  validateSession?: typeof validateActiveSessionFromDb;
}): Promise<SocketTokenResponseDto> {
  const now = input.now ?? new Date();
  const validator = input.validateSession ?? validateActiveSessionFromDb;

  const verified = await validator(
    {
      userId: input.session.userId,
      sessionId: input.session.sessionId,
      sessionVersion: input.session.sessionVersion,
    },
    {
      allowPendingActivation: false,
      now,
    },
  );

  const minted = mintSocketToken({
    userId: verified.userId,
    sessionId: verified.sessionId,
    sessionVersion: verified.sessionVersion,
    role: verified.role,
    signingKey: input.signingKey,
    ttlSeconds: input.ttlSeconds ?? DEFAULT_SOCKET_TOKEN_TTL_SECONDS,
    now,
  });

  return SocketTokenResponseDtoSchema.parse({
    token: minted.token,
    expiresAt: minted.expiresAt,
  });
}

export interface AuthenticatedSocketContext {
  claims: SocketTokenClaims;
  userId: string;
  sessionId: string;
  sessionVersion: number;
  role: UserRole;
  status: UserStatus;
  authorizedRooms: string[];
  tokenExpiresAtMs: number;
  eligibleToClaim: boolean;
}

export async function authenticateSocketConnectionService(input: {
  rawToken: unknown;
  verifyKey: string;
  now?: Date;
  stores?: Partial<RealtimeAuthStores>;
}): Promise<AuthenticatedSocketContext> {
  const now = input.now ?? new Date();
  const stores = { ...DEFAULT_REALTIME_STORES, ...input.stores };

  const claims = verifySocketTokenClaims(input.rawToken, {
    verifyKey: input.verifyKey,
    now,
  });

  const [rawUser, session] = await Promise.all([
    stores.findUserById(claims.sub),
    stores.findSessionById(claims.sid),
  ]);
  const user = toSocketIdentitySnapshot(rawUser);

  const validity = evaluateConnectedSocketSessionValidity({
    user,
    session,
    claimSessionVersion: claims.sv,
    claimRole: claims.role,
    tokenExpiresAtMs: claims.exp * 1000,
    now,
  });

  if (!validity.valid || !user) {
    throw new RealtimeDomainError({
      httpStatus: validity.valid ? 401 : validity.httpStatus,
      code: validity.valid ? 'SESSION_REVOKED' : validity.code,
      message: validity.valid ? 'Session is invalid.' : validity.message,
    });
  }

  const eligibleToClaim = evaluateCourierClaimEligibility(user);

  return {
    claims,
    userId: user.userId,
    sessionId: claims.sid,
    sessionVersion: user.sessionVersion,
    role: user.role,
    status: user.status,
    authorizedRooms: computeAuthorizedSocketBaseRooms({
      userId: user.userId,
      role: user.role,
      status: user.status,
      ...(user.role === 'delivery' ? { eligibleForDeliveryOffers: eligibleToClaim } : {}),
    }),
    tokenExpiresAtMs: claims.exp * 1000,
    eligibleToClaim,
  };
}

export async function revalidateConnectedSocketSessionService(input: {
  userId: string;
  sessionId: string;
  claimSessionVersion: number;
  claimRole: UserRole;
  tokenExpiresAtMs: number;
  now?: Date;
  stores?: Partial<RealtimeAuthStores>;
}): Promise<SocketSessionValidityResult & { user?: SocketIdentitySnapshot }> {
  const now = input.now ?? new Date();
  if (input.tokenExpiresAtMs <= now.getTime()) {
    return {
      valid: false,
      httpStatus: 401,
      reason: 'token_expired',
      code: 'TOKEN_EXPIRED',
      message: 'Socket token has expired.',
    };
  }

  const parsedUserId = ObjectIdSchema.safeParse(input.userId);
  if (!parsedUserId.success) {
    return {
      valid: false,
      httpStatus: 401,
      reason: 'session_revoked',
      code: 'SESSION_REVOKED',
      message: 'Socket identity is invalid.',
    };
  }

  const stores = { ...DEFAULT_REALTIME_STORES, ...input.stores };
  const [rawUser, session] = await Promise.all([
    stores.findUserById(parsedUserId.data),
    stores.findSessionById(input.sessionId),
  ]);
  const user = toSocketIdentitySnapshot(rawUser);

  const validity = evaluateConnectedSocketSessionValidity({
    user,
    session,
    claimSessionVersion: input.claimSessionVersion,
    claimRole: input.claimRole,
    tokenExpiresAtMs: input.tokenExpiresAtMs,
    now,
  });

  if (!validity.valid) {
    return validity;
  }

  return {
    valid: true,
    ...(user ? { user } : {}),
  };
}

export async function processSocketHeartbeatService(input: {
  socketIdentity: {
    userId: string;
    sessionId: string;
    sessionVersion: number;
    role: UserRole;
    tokenExpiresAtMs: number;
  };
  rawPayload: unknown;
  now?: Date;
  writeThrottleMs?: number;
  rateLimiter?: RateLimiter;
  stores?: Partial<RealtimeAuthStores>;
}): Promise<SocketHeartbeatAckData> {
  const now = input.now ?? new Date();
  const parsedPayload = SocketHeartbeatInputSchema.safeParse(input.rawPayload ?? {});
  if (!parsedPayload.success) {
    throw new RealtimeDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: 'Heartbeat payload must be an empty object.',
    });
  }

  const limiter = input.rateLimiter ?? defaultSocketRateLimiter;
  const floodCheck = limiter.consume(
    `socket:heartbeat:${input.socketIdentity.userId}:${input.socketIdentity.sessionId}`,
    12,
    60,
    now,
  );
  if (!floodCheck.allowed) {
    throw new RealtimeDomainError({
      httpStatus: 429,
      code: 'HEARTBEAT_RATE_LIMITED',
      message: 'Heartbeat rate limit exceeded.',
      retryAfterSeconds: floodCheck.retryAfterSeconds,
    });
  }

  const revalidation = await revalidateConnectedSocketSessionService({
    userId: input.socketIdentity.userId,
    sessionId: input.socketIdentity.sessionId,
    claimSessionVersion: input.socketIdentity.sessionVersion,
    claimRole: input.socketIdentity.role,
    tokenExpiresAtMs: input.socketIdentity.tokenExpiresAtMs,
    now,
    stores: input.stores,
  });

  if (!revalidation.valid || !revalidation.user) {
    throw new RealtimeDomainError({
      httpStatus: revalidation.valid ? 401 : revalidation.httpStatus,
      code: revalidation.valid ? 'SESSION_REVOKED' : revalidation.code,
      message: revalidation.valid ? 'Session is no longer active.' : revalidation.message,
    });
  }

  const stores = { ...DEFAULT_REALTIME_STORES, ...input.stores };
  const throttleMs = input.writeThrottleMs ?? SOCKET_HEARTBEAT_WRITE_THROTTLE_MS;

  await Promise.all([
    stores.touchUserLastSeen(revalidation.user.userId, now, throttleMs),
    stores.touchSessionLastSeen(input.socketIdentity.sessionId, now, throttleMs),
  ]);

  return SocketHeartbeatAckDataSchema.parse({
    serverTime: now.toISOString(),
    eligibleToClaim: evaluateCourierClaimEligibility(revalidation.user),
  });
}

export async function authorizeJoinOrderRoomService(input: {
  socketIdentity: {
    userId: string;
    sessionId: string;
    sessionVersion: number;
    role: UserRole;
    tokenExpiresAtMs: number;
  };
  rawPayload: unknown;
  now?: Date;
  stores?: Partial<RealtimeAuthStores>;
  issueTrackingEpoch?: () => string;
}): Promise<JoinOrderRoomAckData> {
  const now = input.now ?? new Date();
  const parsedInput = JoinOrderRoomInputSchema.safeParse(input.rawPayload);
  if (!parsedInput.success) {
    throw new RealtimeDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: 'orderId and assignmentId must both be valid object identifiers.',
    });
  }

  const revalidation = await revalidateConnectedSocketSessionService({
    userId: input.socketIdentity.userId,
    sessionId: input.socketIdentity.sessionId,
    claimSessionVersion: input.socketIdentity.sessionVersion,
    claimRole: input.socketIdentity.role,
    tokenExpiresAtMs: input.socketIdentity.tokenExpiresAtMs,
    now,
    stores: input.stores,
  });

  if (!revalidation.valid || !revalidation.user) {
    throw new RealtimeDomainError({
      httpStatus: revalidation.valid ? 401 : revalidation.httpStatus,
      code: revalidation.valid ? 'SESSION_REVOKED' : revalidation.code,
      message: revalidation.valid ? 'Session is no longer active.' : revalidation.message,
    });
  }

  const stores = { ...DEFAULT_REALTIME_STORES, ...input.stores };
  const order = await stores.findOrderById(parsedInput.data.orderId);
  if (!order) {
    throw new RealtimeDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Order or active delivery assignment was not found.',
    });
  }

  if (
    !order.currentAssignmentId ||
    order.currentAssignmentId.toHexString() !== parsedInput.data.assignmentId
  ) {
    throw new RealtimeDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'No active delivery assignment matches this order.',
    });
  }

  const assignmentAuthorized = stores.verifyAssignmentAccess
    ? await stores.verifyAssignmentAccess({
        order,
        assignmentId: parsedInput.data.assignmentId,
        actorUserId: revalidation.user.userId,
        actorRole: revalidation.user.role,
      })
    : undefined;

  const participantResolution = resolveOrderRoomParticipants({
    orderCustomerId: order.customerId.toHexString(),
    orderCurrentAssignmentId: order.currentAssignmentId?.toHexString() ?? null,
    orderDeliveryPartnerId: order.deliveryPartnerId?.toHexString() ?? null,
    requestedAssignmentId: parsedInput.data.assignmentId,
    actorUserId: revalidation.user.userId,
    actorRole: revalidation.user.role,
    assignmentAuthorized,
  });

  if (!participantResolution.allowed) {
    throw new RealtimeDomainError({
      httpStatus: 403,
      code: 'ROOM_ACCESS_DENIED',
      message: participantResolution.reason,
    });
  }

  const canCarryLiveTracking =
    revalidation.user.role === 'delivery' &&
    (order.orderStatus === 'Assigned' ||
      order.orderStatus === 'PickedUp' ||
      order.orderStatus === 'OutForDelivery');

  const canSendChat = (CHAT_ACTIVE_ORDER_STATUSES as readonly OrderStatus[]).includes(
    order.orderStatus,
  );

  const trackingEpoch = canCarryLiveTracking
    ? (input.issueTrackingEpoch?.() ?? crypto.randomBytes(12).toString('hex'))
    : undefined;

  return JoinOrderRoomAckDataSchema.parse({
    room: participantResolution.room,
    orderId: order._id.toHexString(),
    assignmentId: parsedInput.data.assignmentId,
    orderVersion: order.version,
    ...(trackingEpoch ? { trackingEpoch } : {}),
    canSend: canSendChat,
  });
}

export async function authorizeSubscribeTrackingService(input: {
  socketIdentity: {
    userId: string;
    sessionId: string;
    sessionVersion: number;
    role: UserRole;
    tokenExpiresAtMs: number;
  };
  rawPayload: unknown;
  now?: Date;
  stores?: Partial<RealtimeAuthStores>;
}): Promise<SubscribeTrackingAckData> {
  const now = input.now ?? new Date();
  const parsedInput = SubscribeTrackingInputSchema.safeParse(input.rawPayload);
  if (!parsedInput.success) {
    throw new RealtimeDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: 'orderId and assignmentId must both be valid object identifiers.',
    });
  }

  const revalidation = await revalidateConnectedSocketSessionService({
    userId: input.socketIdentity.userId,
    sessionId: input.socketIdentity.sessionId,
    claimSessionVersion: input.socketIdentity.sessionVersion,
    claimRole: input.socketIdentity.role,
    tokenExpiresAtMs: input.socketIdentity.tokenExpiresAtMs,
    now,
    stores: input.stores,
  });

  if (!revalidation.valid || !revalidation.user) {
    throw new RealtimeDomainError({
      httpStatus: revalidation.valid ? 401 : revalidation.httpStatus,
      code: revalidation.valid ? 'SESSION_REVOKED' : revalidation.code,
      message: revalidation.valid ? 'Session is no longer active.' : revalidation.message,
    });
  }

  const stores = { ...DEFAULT_REALTIME_STORES, ...input.stores };
  const [order, assignment] = await Promise.all([
    stores.findOrderById(parsedInput.data.orderId),
    stores.findAssignmentById ? stores.findAssignmentById(parsedInput.data.assignmentId) : null,
  ]);

  if (
    !order ||
    !assignment ||
    !order.currentAssignmentId?.equals(assignment._id) ||
    !assignment.orderId.equals(order._id)
  ) {
    throw new RealtimeDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Active delivery assignment for tracking was not found.',
    });
  }

  const viewerAccess = evaluateOrderTrackingViewerAccess({
    actorId: revalidation.user.userId,
    actorRole: revalidation.user.role,
    order: {
      orderCustomerId: order.customerId,
      orderStatus: order.orderStatus,
      orderCurrentAssignmentId: order.currentAssignmentId ?? null,
      orderDeliveryPartnerId: order.deliveryPartnerId ?? null,
      assignment: {
        _id: assignment._id,
        status: assignment.status,
        isActive: assignment.isActive,
        assignedTo: assignment.assignedTo,
        custodyStatus: assignment.custodyStatus,
      },
    },
  });

  if (!viewerAccess.allowed) {
    throw new RealtimeDomainError({
      httpStatus: 403,
      code: 'ROOM_ACCESS_DENIED',
      message: 'You are not authorized to subscribe to live tracking for this order.',
    });
  }

  if (
    !assignment.isActive ||
    assignment.status !== 'Assigned' ||
    (order.orderStatus !== 'Assigned' &&
      order.orderStatus !== 'PickedUp' &&
      order.orderStatus !== 'OutForDelivery')
  ) {
    throw new RealtimeDomainError({
      httpStatus: 409,
      code: 'TRACKING_NOT_ACTIVE',
      message: `Live tracking stream is not active for order status "${order.orderStatus}".`,
    });
  }

  return SubscribeTrackingAckDataSchema.parse({
    room: buildTrackingRoom(assignment._id.toHexString()),
    assignmentId: assignment._id.toHexString(),
    orderVersion: order.version,
  });
}

export interface ProcessDriverLocationUpdateResult {
  ack: DriverLocationUpdateAckData;
  broadcast: CourierLocationUpdatedEventPayload;
  trackingRoom: string;
  acceptedLocation: LastAcceptedLocationMeta;
  orderId: string;
  staleAfterSeconds: number;
}

export async function processDriverLocationUpdateService(input: {
  socketIdentity: {
    userId: string;
    sessionId: string;
    sessionVersion: number;
    role: UserRole;
    tokenExpiresAtMs: number;
  };
  rawPayload: unknown;
  expectedStreamEpoch: string | null | undefined;
  lastAccepted?: LastAcceptedLocationMeta | null;
  policy?: GpsValidationPolicy;
  now?: Date;
  stores?: Partial<RealtimeAuthStores>;
}): Promise<ProcessDriverLocationUpdateResult> {
  const now = input.now ?? new Date();
  if (input.socketIdentity.role !== 'delivery') {
    throw new RealtimeDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Only active couriers may publish live location updates.',
    });
  }

  const parsedPayload = DriverLocationUpdatePayloadSchema.safeParse(input.rawPayload);
  if (!parsedPayload.success) {
    throw new RealtimeDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: 'GPS location payload is invalid.',
    });
  }
  const sample = parsedPayload.data;

  const revalidation = await revalidateConnectedSocketSessionService({
    userId: input.socketIdentity.userId,
    sessionId: input.socketIdentity.sessionId,
    claimSessionVersion: input.socketIdentity.sessionVersion,
    claimRole: input.socketIdentity.role,
    tokenExpiresAtMs: input.socketIdentity.tokenExpiresAtMs,
    now,
    stores: input.stores,
  });

  if (!revalidation.valid || !revalidation.user) {
    throw new RealtimeDomainError({
      httpStatus: revalidation.valid ? 401 : revalidation.httpStatus,
      code: revalidation.valid ? 'SESSION_REVOKED' : revalidation.code,
      message: revalidation.valid ? 'Session is no longer active.' : revalidation.message,
    });
  }

  if (!input.expectedStreamEpoch) {
    throw new RealtimeDomainError({
      httpStatus: 409,
      code: 'STREAM_EPOCH_INVALID',
      message: 'Join the order room first to establish a live tracking streamEpoch.',
    });
  }

  const stores = { ...DEFAULT_REALTIME_STORES, ...input.stores };
  const assignment = stores.findAssignmentById
    ? await stores.findAssignmentById(sample.assignmentId)
    : null;

  if (!assignment) {
    throw new RealtimeDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found.',
    });
  }

  if (
    !assignment.isActive ||
    assignment.status !== 'Assigned' ||
    assignment.assignedTo?.toHexString() !== revalidation.user.userId
  ) {
    throw new RealtimeDomainError({
      httpStatus: 409,
      code: 'TRACKING_NOT_ACTIVE',
      message: 'Courier assignment is not active for location sharing.',
    });
  }

  const [order, storeSettings] = await Promise.all([
    stores.findOrderById(assignment.orderId.toHexString()),
    stores.getStoreSettings ? stores.getStoreSettings() : Promise.resolve(null),
  ]);

  if (
    !order ||
    order.orderStatus !== 'OutForDelivery' ||
    !order.currentAssignmentId?.equals(assignment._id) ||
    order.deliveryPartnerId?.toHexString() !== revalidation.user.userId
  ) {
    throw new RealtimeDomainError({
      httpStatus: 409,
      code: 'TRACKING_NOT_ACTIVE',
      message: 'Location updates are only accepted while the order is OutForDelivery.',
    });
  }

  let effectiveLastAccepted: LastAcceptedLocationMeta | null = input.lastAccepted ?? null;
  if (
    assignment.latestLocation &&
    assignment.latestLocation.streamEpoch === input.expectedStreamEpoch &&
    (!effectiveLastAccepted ||
      effectiveLastAccepted.streamEpoch !== input.expectedStreamEpoch ||
      assignment.latestLocation.sequence > effectiveLastAccepted.sequence)
  ) {
    effectiveLastAccepted = {
      streamEpoch: assignment.latestLocation.streamEpoch,
      sequence: assignment.latestLocation.sequence,
      acceptedAt: assignment.latestLocation.acceptedAt,
      lat: assignment.latestLocation.coordinates[1],
      lng: assignment.latestLocation.coordinates[0],
    };
  }

  const evalResult = evaluateDriverLocationSample({
    sample,
    expectedStreamEpoch: input.expectedStreamEpoch,
    lastAccepted: effectiveLastAccepted,
    ...(input.policy ? { policy: input.policy } : {}),
    now,
  });

  if (!evalResult.accepted) {
    throw new RealtimeDomainError({
      httpStatus: evalResult.httpStatus,
      code: evalResult.code,
      message: evalResult.message,
    });
  }

  if (!stores.upsertDeliveryLocation) {
    throw new RealtimeDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Location persistence store is unavailable.',
    });
  }

  const persisted = await stores.upsertDeliveryLocation({
    assignmentId: assignment._id,
    courierId: new Types.ObjectId(revalidation.user.userId),
    location: {
      type: 'Point',
      coordinates: [sample.lng, sample.lat],
      accuracyMeters: sample.accuracyMeters,
      capturedAt: evalResult.capturedAt,
      acceptedAt: evalResult.acceptedAt,
      recordedAt: evalResult.acceptedAt,
      sequence: sample.sequence,
      streamEpoch: sample.streamEpoch,
    },
  });

  if (!persisted) {
    throw new RealtimeDomainError({
      httpStatus: 409,
      code: 'STALE_LOCATION',
      message: 'Location update was superseded by a newer sequence or ended trip.',
    });
  }

  const acceptedIso = evalResult.acceptedAt.toISOString();
  const capturedIso = evalResult.capturedAt.toISOString();

  return {
    ack: DriverLocationUpdateAckDataSchema.parse({
      acceptedAt: acceptedIso,
      sequence: sample.sequence,
    }),
    broadcast: CourierLocationUpdatedEventPayloadSchema.parse({
      assignmentId: assignment._id.toHexString(),
      lat: sample.lat,
      lng: sample.lng,
      accuracyMeters: sample.accuracyMeters,
      capturedAt: capturedIso,
      acceptedAt: acceptedIso,
      sequence: sample.sequence,
      streamEpoch: sample.streamEpoch,
    }),
    trackingRoom: buildTrackingRoom(assignment._id.toHexString()),
    acceptedLocation: {
      streamEpoch: sample.streamEpoch,
      sequence: sample.sequence,
      acceptedAt: evalResult.acceptedAt,
      lat: sample.lat,
      lng: sample.lng,
    },
    orderId: order._id.toHexString(),
    staleAfterSeconds: storeSettings?.staleLocationSeconds ?? 30,
  };
}

export interface ProcessSocketChatSendResult {
  ack: ChatMessageDto;
  broadcast: ChatMessageDto;
  isReplay: boolean;
  rooms: string[];
}

export async function processSocketChatSendService(input: {
  socketIdentity: {
    userId: string;
    sessionId: string;
    sessionVersion: number;
    role: UserRole;
    tokenExpiresAtMs: number;
  };
  rawPayload: unknown;
  now?: Date;
  stores?: Partial<RealtimeAuthStores>;
  chatOptions?: ChatPolicyOptions;
}): Promise<ProcessSocketChatSendResult> {
  const now = input.now ?? new Date();
  if (input.socketIdentity.role === 'admin') {
    throw new RealtimeDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Store administrators cannot send messages in private delivery chat.',
    });
  }

  const parsedPayload = SocketChatSendPayloadSchema.safeParse(input.rawPayload);
  if (!parsedPayload.success) {
    throw new RealtimeDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: parsedPayload.error.issues[0]?.message ?? 'Chat message payload is invalid.',
    });
  }

  const revalidation = await revalidateConnectedSocketSessionService({
    userId: input.socketIdentity.userId,
    sessionId: input.socketIdentity.sessionId,
    claimSessionVersion: input.socketIdentity.sessionVersion,
    claimRole: input.socketIdentity.role,
    tokenExpiresAtMs: input.socketIdentity.tokenExpiresAtMs,
    now,
    stores: input.stores,
  });

  if (!revalidation.valid || !revalidation.user) {
    throw new RealtimeDomainError({
      httpStatus: revalidation.valid ? 401 : revalidation.httpStatus,
      code: revalidation.valid ? 'SESSION_REVOKED' : revalidation.code,
      message: revalidation.valid ? 'Session is no longer active.' : revalidation.message,
    });
  }

  try {
    const sent = await sendChatMessageService({
      actor: {
        userId: revalidation.user.userId,
        role: revalidation.user.role,
        status: revalidation.user.status,
        activeOrderId: revalidation.user.activeOrderId
          ? typeof revalidation.user.activeOrderId === 'string'
            ? revalidation.user.activeOrderId
            : revalidation.user.activeOrderId.toHexString()
          : null,
        activeAssignmentId: revalidation.user.activeAssignmentId
          ? typeof revalidation.user.activeAssignmentId === 'string'
            ? revalidation.user.activeAssignmentId
            : revalidation.user.activeAssignmentId.toHexString()
          : null,
      },
      assignmentId: parsedPayload.data.assignmentId,
      rawBody: {
        clientMessageId: parsedPayload.data.clientMessageId,
        text: parsedPayload.data.text,
      },
      emitViaOutbox: false,
      now,
      ...input.chatOptions,
    });

    return {
      ack: sent.message,
      broadcast: sent.message,
      isReplay: sent.isReplay,
      rooms: sent.broadcastRooms,
    };
  } catch (error: unknown) {
    if (error instanceof ChatDomainError) {
      throw new RealtimeDomainError({
        httpStatus: error.httpStatus === 404 ? 404 : error.httpStatus,
        code: error.code,
        message: error.message,
        ...(error.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: error.retryAfterSeconds }
          : {}),
      });
    }
    throw error;
  }
}
