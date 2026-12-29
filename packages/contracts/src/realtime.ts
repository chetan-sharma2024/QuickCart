import { z } from 'zod';
import {
  ChatMessageDtoSchema,
  SocketChatReadUpdatedPayloadSchema,
  SocketChatSendPayloadSchema,
} from './chat.js';
import { OrderStatusSchema, UserRoleSchema } from './enums.js';
import { SocketNotificationCreatedPayloadSchema } from './notifications.js';
import {
  ApiErrorPayloadSchema,
  CorrelationIdSchema,
  resolveCorrelationId,
  type ApiErrorCode,
  type ApiErrorDetail,
  type CorrelationId,
} from './envelopes.js';
import { CurrencyCodeSchema } from './persistence.js';
import {
  IsoDateSchema,
  MinorUnitsSchema,
  ObjectIdSchema,
  VersionSchema,
  trimmedStringSchema,
} from './primitives.js';

export const SOCKET_TOKEN_ISSUER = 'quickcart-web' as const;
export const SOCKET_TOKEN_AUDIENCE = 'quickcart-realtime' as const;

export const DEFAULT_SOCKET_TOKEN_TTL_SECONDS = 120;
export const DEFAULT_SOCKET_HEARTBEAT_INTERVAL_MS = 25_000;
export const DEFAULT_SOCKET_ACK_TIMEOUT_MS = 5_000;
export const DEFAULT_SOCKET_SESSION_CHECK_INTERVAL_MS = 10_000;
export const DEFAULT_SOCKET_OUTBOX_POLL_INTERVAL_MS = 1_000;
export const SOCKET_HEARTBEAT_WRITE_THROTTLE_MS = 15_000;

/**
 * `docs/stage-00-scope-and-decisions.md` records API-083 (`POST /internal/broadcast`) and
 * `INTERNAL` rate limits as unapproved/disabled unless deployment topology separates the outbox
 * worker from the Socket.io host. In QuickCart, `apps/realtime` hosts both the leased
 * `EventOutbox` worker and the Socket.io broker in-process, so Stage 10 uses direct in-process
 * publication and leaves `/internal/broadcast` unexposed.
 */
export const STAGE_10_API_083_ENABLED = false as const;

export const STAGE_10_ERROR_CODES = [
  'UNAUTHENTICATED',
  'SESSION_REVOKED',
  'ACCOUNT_SUSPENDED',
  'ACCOUNT_NOT_ACTIVE',
  'FORBIDDEN',
  'INVALID_SOCKET_TOKEN',
  'TOKEN_EXPIRED',
  'ORIGIN_NOT_ALLOWED',
  'HEARTBEAT_RATE_LIMITED',
  'ASSIGNMENT_NOT_FOUND',
  'ROOM_ACCESS_DENIED',
  'ACK_TIMEOUT',
  'CSRF_MISMATCH',
  'TRACKING_NOT_ACTIVE',
  'STALE_LOCATION',
  'STREAM_EPOCH_INVALID',
  'RATE_LIMITED',
] as const;
export type Stage10ErrorCode = (typeof STAGE_10_ERROR_CODES)[number];

// ---------------------------------------------------------------------------
// API-012 POST /api/auth/socket-token
// ---------------------------------------------------------------------------

export const SocketTokenResponseDtoSchema = z.strictObject({
  token: trimmedStringSchema(32, 4096, 'Socket token'),
  expiresAt: IsoDateSchema,
});
export type SocketTokenResponseDto = z.infer<typeof SocketTokenResponseDtoSchema>;

export const SocketTokenClaimsSchema = z.strictObject({
  iss: z.literal(SOCKET_TOKEN_ISSUER),
  aud: z.literal(SOCKET_TOKEN_AUDIENCE),
  sub: ObjectIdSchema,
  sid: trimmedStringSchema(16, 128, 'Session ID'),
  sv: VersionSchema,
  role: UserRoleSchema,
  jti: trimmedStringSchema(8, 128, 'Token ID'),
  iat: z.number().int().positive(),
  exp: z.number().int().positive(),
});
export type SocketTokenClaims = z.infer<typeof SocketTokenClaimsSchema>;

// ---------------------------------------------------------------------------
// Canonical Room Names (strictly server-derived; never client-supplied)
// ---------------------------------------------------------------------------

export const DELIVERY_PARTNERS_ROOM = 'role:delivery_partners' as const;
export const ADMIN_OPERATIONS_ROOM = 'admin:operations' as const;

export function buildUserRoom(userId: string): string {
  const validUserId = ObjectIdSchema.parse(userId);
  return `user:${validUserId}`;
}

export function buildAssignmentRoom(assignmentId: string): string {
  const validAssignmentId = ObjectIdSchema.parse(assignmentId);
  return `assignment:${validAssignmentId}`;
}

export function buildTrackingRoom(assignmentId: string): string {
  const validAssignmentId = ObjectIdSchema.parse(assignmentId);
  return `tracking:${validAssignmentId}`;
}

// ---------------------------------------------------------------------------
// ASD §§25–27 Socket Commands, Ack Envelopes & Broadcast Event Contracts
// ---------------------------------------------------------------------------

export const SocketHeartbeatInputSchema = z.strictObject({});
export type SocketHeartbeatInput = z.infer<typeof SocketHeartbeatInputSchema>;

export const SocketHeartbeatAckDataSchema = z.strictObject({
  serverTime: IsoDateSchema,
  eligibleToClaim: z.boolean(),
});
export type SocketHeartbeatAckData = z.infer<typeof SocketHeartbeatAckDataSchema>;

export const JoinOrderRoomInputSchema = z.strictObject({
  orderId: ObjectIdSchema,
  assignmentId: ObjectIdSchema,
});
export type JoinOrderRoomInput = z.infer<typeof JoinOrderRoomInputSchema>;

export const JoinOrderRoomAckDataSchema = z.strictObject({
  room: z.string().regex(/^assignment:[0-9a-fA-F]{24}$/),
  orderId: ObjectIdSchema,
  assignmentId: ObjectIdSchema,
  orderVersion: VersionSchema.optional(),
  trackingEpoch: trimmedStringSchema(8, 128, 'Tracking epoch').optional(),
  canSend: z.boolean().optional(),
});
export type JoinOrderRoomAckData = z.infer<typeof JoinOrderRoomAckDataSchema>;

export const SubscribeTrackingInputSchema = z.strictObject({
  orderId: ObjectIdSchema,
  assignmentId: ObjectIdSchema,
});
export type SubscribeTrackingInput = z.infer<typeof SubscribeTrackingInputSchema>;

export const SubscribeTrackingAckDataSchema = z.strictObject({
  room: z.string().regex(/^tracking:[0-9a-fA-F]{24}$/),
  assignmentId: ObjectIdSchema,
  orderVersion: VersionSchema,
});
export type SubscribeTrackingAckData = z.infer<typeof SubscribeTrackingAckDataSchema>;

export const DriverLocationUpdatePayloadSchema = z.strictObject({
  assignmentId: ObjectIdSchema,
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0).max(5000),
  capturedAt: IsoDateSchema,
  sequence: z.number().int().min(1),
  streamEpoch: trimmedStringSchema(8, 128, 'Stream epoch'),
});
export type DriverLocationUpdatePayload = z.infer<typeof DriverLocationUpdatePayloadSchema>;

export const DriverLocationUpdateAckDataSchema = z.strictObject({
  acceptedAt: IsoDateSchema,
  sequence: z.number().int().min(1),
});
export type DriverLocationUpdateAckData = z.infer<typeof DriverLocationUpdateAckDataSchema>;

export const CourierLocationUpdatedEventPayloadSchema = z.strictObject({
  assignmentId: ObjectIdSchema,
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0).max(5000),
  capturedAt: IsoDateSchema,
  acceptedAt: IsoDateSchema,
  sequence: z.number().int().min(1),
  streamEpoch: trimmedStringSchema(8, 128, 'Stream epoch'),
});
export type CourierLocationUpdatedEventPayload = z.infer<
  typeof CourierLocationUpdatedEventPayloadSchema
>;

export const TrackingStaleEventPayloadSchema = z.strictObject({
  assignmentId: ObjectIdSchema,
  reason: trimmedStringSchema(2, 200, 'Stale tracking reason'),
  status: z.enum(['stale', 'inactive', 'ended']),
});
export type TrackingStaleEventPayload = z.infer<typeof TrackingStaleEventPayloadSchema>;

export const OrderStatusUpdatedEventPayloadSchema = z.strictObject({
  eventId: trimmedStringSchema(1, 128, 'Event ID'),
  orderId: ObjectIdSchema,
  status: OrderStatusSchema,
  version: VersionSchema,
  updatedAt: IsoDateSchema,
  emittedAt: IsoDateSchema,
});
export type OrderStatusUpdatedEventPayload = z.infer<typeof OrderStatusUpdatedEventPayloadSchema>;

export const ACCESS_REVOKED_REASONS = [
  'session_revoked',
  'token_expired',
  'account_suspended',
  'account_not_active',
  'role_changed',
  'assignment_revoked',
  'assignment_failed',
  'assignment_completed',
] as const;
export const AccessRevokedReasonSchema = z.enum(ACCESS_REVOKED_REASONS);
export type AccessRevokedReason = z.infer<typeof AccessRevokedReasonSchema>;

export const ACCESS_REVOCATION_SCOPES = ['session', 'assignment'] as const;
export const AccessRevocationScopeSchema = z.enum(ACCESS_REVOCATION_SCOPES);
export type AccessRevocationScope = z.infer<typeof AccessRevocationScopeSchema>;

export const AccessRevokedEventPayloadSchema = z.strictObject({
  reason: AccessRevokedReasonSchema,
  scope: AccessRevocationScopeSchema,
  orderId: ObjectIdSchema.optional(),
  assignmentId: ObjectIdSchema.optional(),
  emittedAt: IsoDateSchema,
});
export type AccessRevokedEventPayload = z.infer<typeof AccessRevokedEventPayloadSchema>;

export const NewDeliveryRequestEventPayloadSchema = z.strictObject({
  eventId: trimmedStringSchema(1, 128, 'Event ID'),
  id: ObjectIdSchema,
  orderId: ObjectIdSchema,
  orderNumber: trimmedStringSchema(4, 32, 'Order number'),
  attemptNumber: z.number().int().min(1),
  coarseArea: trimmedStringSchema(2, 160, 'Coarse delivery area'),
  itemCount: z.number().int().min(1),
  payoutMinor: MinorUnitsSchema,
  currency: CurrencyCodeSchema,
  expiresAt: IsoDateSchema,
  version: VersionSchema,
  emittedAt: IsoDateSchema,
});
export type NewDeliveryRequestEventPayload = z.infer<typeof NewDeliveryRequestEventPayloadSchema>;

export const AssignmentTakenEventPayloadSchema = z.strictObject({
  eventId: trimmedStringSchema(1, 128, 'Event ID'),
  assignmentId: ObjectIdSchema,
  orderId: ObjectIdSchema,
  version: VersionSchema,
  takenAt: IsoDateSchema,
  emittedAt: IsoDateSchema,
});
export type AssignmentTakenEventPayload = z.infer<typeof AssignmentTakenEventPayloadSchema>;

export const AssignmentRevokedEventPayloadSchema = z.strictObject({
  eventId: trimmedStringSchema(1, 128, 'Event ID'),
  assignmentId: ObjectIdSchema,
  orderId: ObjectIdSchema,
  reason: trimmedStringSchema(1, 300, 'Revocation reason'),
  revokedAt: IsoDateSchema,
  emittedAt: IsoDateSchema,
});
export type AssignmentRevokedEventPayload = z.infer<typeof AssignmentRevokedEventPayloadSchema>;

export const SocketAckErrorEnvelopeSchema = z.strictObject({
  success: z.literal(false),
  error: ApiErrorPayloadSchema,
  correlationId: CorrelationIdSchema,
});
export type SocketAckErrorEnvelope = z.infer<typeof SocketAckErrorEnvelopeSchema>;

export function createSocketAckSuccessEnvelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return z.strictObject({
    success: z.literal(true),
    data: dataSchema,
    correlationId: CorrelationIdSchema,
  });
}

export interface SocketAckSuccessEnvelope<T> {
  success: true;
  data: T;
  correlationId: CorrelationId;
}

export type SocketAckEnvelope<T> = SocketAckSuccessEnvelope<T> | SocketAckErrorEnvelope;

export function buildSocketAckSuccess<T>(
  data: T,
  correlationId?: string | null,
): SocketAckSuccessEnvelope<T> {
  return {
    success: true,
    data,
    correlationId: resolveCorrelationId(correlationId),
  };
}

export function buildSocketAckError(
  code: ApiErrorCode,
  message: string,
  correlationId?: string | null,
  details?: ApiErrorDetail[],
): SocketAckErrorEnvelope {
  return SocketAckErrorEnvelopeSchema.parse({
    success: false,
    error: {
      code,
      message,
      ...(details !== undefined && details.length > 0 ? { details } : {}),
    },
    correlationId: resolveCorrelationId(correlationId),
  });
}

// Stage 12/13/11/14 future contract schemas — registered for contract parity, inactive in Stage 10.
export const FutureDriverLocationUpdatePayloadSchema = z.strictObject({
  assignmentId: ObjectIdSchema,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyMeters: z.number().min(0).max(5000),
  streamEpoch: z.number().int().min(0),
});

export const FutureChatSendPayloadSchema = z.strictObject({
  assignmentId: ObjectIdSchema,
  clientMessageId: trimmedStringSchema(8, 128, 'Client message ID'),
  body: trimmedStringSchema(1, 1000, 'Message body'),
});

export interface SocketEventContractDescriptor {
  readonly eventName: string;
  readonly direction: 'client_to_server' | 'server_to_client';
  readonly ownerStage: 10 | 11 | 12 | 13 | 14 | 15;
  readonly stage10Active: boolean;
  readonly stage12Active: boolean;
  readonly stage13Active: boolean;
  readonly stage15Active: boolean;
  readonly deprecated?: boolean;
  readonly requiresAck: boolean;
  readonly schema: z.ZodType;
}

/**
 * Shared ASD §§25–27 event contract registry.
 * `stage10Active` through `stage15Active` track cumulative feature enablement across stages.
 * `chat-send` is retained only as a deprecated Stage 10 placeholder entry (`deprecated: true`).
 */
export const SOCKET_EVENT_CONTRACT_REGISTRY = {
  heartbeat: {
    eventName: 'heartbeat',
    direction: 'client_to_server',
    ownerStage: 10,
    stage10Active: true,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: true,
    schema: SocketHeartbeatInputSchema,
  },
  'join-order-room': {
    eventName: 'join-order-room',
    direction: 'client_to_server',
    ownerStage: 10,
    stage10Active: true,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: true,
    schema: JoinOrderRoomInputSchema,
  },
  'subscribe-tracking': {
    eventName: 'subscribe-tracking',
    direction: 'client_to_server',
    ownerStage: 12,
    stage10Active: false,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: true,
    schema: SubscribeTrackingInputSchema,
  },
  'order-status-updated': {
    eventName: 'order-status-updated',
    direction: 'server_to_client',
    ownerStage: 10,
    stage10Active: true,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: false,
    schema: OrderStatusUpdatedEventPayloadSchema,
  },
  'access-revoked': {
    eventName: 'access-revoked',
    direction: 'server_to_client',
    ownerStage: 10,
    stage10Active: true,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: false,
    schema: AccessRevokedEventPayloadSchema,
  },
  'new-delivery-request': {
    eventName: 'new-delivery-request',
    direction: 'server_to_client',
    ownerStage: 11,
    stage10Active: true,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: false,
    schema: NewDeliveryRequestEventPayloadSchema,
  },
  'assignment-taken': {
    eventName: 'assignment-taken',
    direction: 'server_to_client',
    ownerStage: 11,
    stage10Active: true,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: false,
    schema: AssignmentTakenEventPayloadSchema,
  },
  'assignment-revoked': {
    eventName: 'assignment-revoked',
    direction: 'server_to_client',
    ownerStage: 11,
    stage10Active: true,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: false,
    schema: AssignmentRevokedEventPayloadSchema,
  },
  'driver-location-update': {
    eventName: 'driver-location-update',
    direction: 'client_to_server',
    ownerStage: 12,
    stage10Active: false,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: true,
    schema: DriverLocationUpdatePayloadSchema,
  },
  'courier-location-updated': {
    eventName: 'courier-location-updated',
    direction: 'server_to_client',
    ownerStage: 12,
    stage10Active: false,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: false,
    schema: CourierLocationUpdatedEventPayloadSchema,
  },
  'tracking-stale': {
    eventName: 'tracking-stale',
    direction: 'server_to_client',
    ownerStage: 12,
    stage10Active: false,
    stage12Active: true,
    stage13Active: true,
    stage15Active: true,
    requiresAck: false,
    schema: TrackingStaleEventPayloadSchema,
  },
  'chat-send': {
    eventName: 'chat-send',
    direction: 'client_to_server',
    ownerStage: 13,
    stage10Active: false,
    stage12Active: false,
    stage13Active: false,
    stage15Active: false,
    deprecated: true,
    requiresAck: true,
    schema: FutureChatSendPayloadSchema,
  },
  'send-chat-message': {
    eventName: 'send-chat-message',
    direction: 'client_to_server',
    ownerStage: 13,
    stage10Active: false,
    stage12Active: false,
    stage13Active: true,
    stage15Active: true,
    requiresAck: true,
    schema: SocketChatSendPayloadSchema,
  },
  'receive-chat-message': {
    eventName: 'receive-chat-message',
    direction: 'server_to_client',
    ownerStage: 13,
    stage10Active: false,
    stage12Active: false,
    stage13Active: true,
    stage15Active: true,
    requiresAck: false,
    schema: ChatMessageDtoSchema,
  },
  'chat-read-updated': {
    eventName: 'chat-read-updated',
    direction: 'server_to_client',
    ownerStage: 13,
    stage10Active: false,
    stage12Active: false,
    stage13Active: true,
    stage15Active: true,
    requiresAck: false,
    schema: SocketChatReadUpdatedPayloadSchema,
  },
  'notification-created': {
    eventName: 'notification-created',
    direction: 'server_to_client',
    ownerStage: 15,
    stage10Active: false,
    stage12Active: false,
    stage13Active: false,
    stage15Active: true,
    requiresAck: false,
    schema: SocketNotificationCreatedPayloadSchema,
  },
} as const satisfies Record<string, SocketEventContractDescriptor>;

export type RegisteredSocketEventName = keyof typeof SOCKET_EVENT_CONTRACT_REGISTRY;

export const STAGE_10_ACTIVE_CLIENT_COMMANDS = ['heartbeat', 'join-order-room'] as const;
export const STAGE_12_ACTIVE_CLIENT_COMMANDS = [
  'heartbeat',
  'join-order-room',
  'subscribe-tracking',
  'driver-location-update',
] as const;
export const STAGE_13_ACTIVE_CLIENT_COMMANDS = [
  ...STAGE_12_ACTIVE_CLIENT_COMMANDS,
  'send-chat-message',
] as const;
export const STAGE_10_ACTIVE_SERVER_EVENTS = ['order-status-updated', 'access-revoked'] as const;
export const STAGE_11_ACTIVE_SERVER_EVENTS = [
  'order-status-updated',
  'access-revoked',
  'new-delivery-request',
  'assignment-taken',
  'assignment-revoked',
] as const;
export const STAGE_12_ACTIVE_SERVER_EVENTS = [
  ...STAGE_11_ACTIVE_SERVER_EVENTS,
  'courier-location-updated',
  'tracking-stale',
] as const;
export const STAGE_13_ACTIVE_SERVER_EVENTS = [
  ...STAGE_12_ACTIVE_SERVER_EVENTS,
  'receive-chat-message',
  'chat-read-updated',
] as const;
export const STAGE_15_ACTIVE_SERVER_EVENTS = [
  ...STAGE_13_ACTIVE_SERVER_EVENTS,
  'notification-created',
] as const;

export const ORDER_UI_CONNECTION_STATES = [
  'connecting',
  'connected',
  'disconnected',
  'recovery_failed',
] as const;
export const OrderUiConnectionStateSchema = z.enum(ORDER_UI_CONNECTION_STATES);
export type OrderUiConnectionState = z.infer<typeof OrderUiConnectionStateSchema>;
