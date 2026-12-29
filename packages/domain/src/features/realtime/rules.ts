import {
  ADMIN_OPERATIONS_ROOM,
  DELIVERY_PARTNERS_ROOM,
  buildAssignmentRoom,
  buildUserRoom,
  type AccessRevokedReason,
  type ApiErrorCode,
  type UserRole,
  type UserStatus,
} from '@quickcart/contracts';
import type { Types } from 'mongoose';

export interface SocketIdentitySnapshot {
  userId: string;
  role: UserRole;
  status: UserStatus;
  isAvailable: boolean;
  activeOrderId: Types.ObjectId | string | null;
  activeAssignmentId: Types.ObjectId | string | null;
  sessionVersion: number;
}

export interface SocketSessionSnapshot {
  userId: Types.ObjectId | string;
  sessionId: string;
  sessionVersion: number;
  revokedAt: Date | null;
  expiresAt: Date;
}

export type SocketSessionValidityResult =
  | { valid: true }
  | {
      valid: false;
      httpStatus: 401 | 403;
      reason: AccessRevokedReason;
      code: ApiErrorCode;
      message: string;
    };

export function computeAuthorizedSocketBaseRooms(input: {
  userId: string;
  role: UserRole;
  status: UserStatus;
  eligibleForDeliveryOffers?: boolean;
}): string[] {
  if (input.status !== 'Active') {
    return [];
  }

  const rooms = [buildUserRoom(input.userId)];

  // Role string (`delivery`) is strictly distinct from the broadcast room name (`role:delivery_partners`).
  if (input.role === 'delivery') {
    if (input.eligibleForDeliveryOffers !== false) {
      rooms.push(DELIVERY_PARTNERS_ROOM);
    }
  } else if (input.role === 'admin') {
    rooms.push(ADMIN_OPERATIONS_ROOM);
  }

  return rooms;
}

export function evaluateCourierClaimEligibility(user: {
  role: UserRole;
  status: UserStatus;
  isAvailable: boolean;
  activeOrderId: Types.ObjectId | string | null;
  activeAssignmentId: Types.ObjectId | string | null;
}): boolean {
  return (
    user.role === 'delivery' &&
    user.status === 'Active' &&
    user.isAvailable === true &&
    user.activeOrderId === null &&
    user.activeAssignmentId === null
  );
}

function idsEqual(left: Types.ObjectId | string, right: Types.ObjectId | string): boolean {
  const leftStr = typeof left === 'string' ? left : left.toHexString();
  const rightStr = typeof right === 'string' ? right : right.toHexString();
  return leftStr === rightStr;
}

export function evaluateConnectedSocketSessionValidity(input: {
  user: SocketIdentitySnapshot | null;
  session: SocketSessionSnapshot | null;
  claimSessionVersion: number;
  claimRole: UserRole;
  tokenExpiresAtMs: number;
  now: Date;
}): SocketSessionValidityResult {
  if (input.tokenExpiresAtMs <= input.now.getTime()) {
    return {
      valid: false,
      httpStatus: 401,
      reason: 'token_expired',
      code: 'TOKEN_EXPIRED',
      message: 'Socket token has expired.',
    };
  }

  if (!input.user) {
    return {
      valid: false,
      httpStatus: 401,
      reason: 'session_revoked',
      code: 'SESSION_REVOKED',
      message: 'Your session is no longer valid.',
    };
  }

  if (input.user.status === 'Suspended') {
    return {
      valid: false,
      httpStatus: 403,
      reason: 'account_suspended',
      code: 'ACCOUNT_SUSPENDED',
      message: 'Account has been suspended.',
    };
  }

  if (input.user.status !== 'Active') {
    return {
      valid: false,
      httpStatus: 403,
      reason: 'account_not_active',
      code: 'ACCOUNT_NOT_ACTIVE',
      message: 'Active account status is required for real-time connections.',
    };
  }

  if (
    !input.session ||
    !idsEqual(input.session.userId, input.user.userId) ||
    input.session.revokedAt !== null ||
    input.session.expiresAt.getTime() <= input.now.getTime() ||
    input.session.sessionVersion !== input.user.sessionVersion ||
    input.claimSessionVersion !== input.user.sessionVersion
  ) {
    return {
      valid: false,
      httpStatus: 401,
      reason: 'session_revoked',
      code: 'SESSION_REVOKED',
      message: 'Session has been revoked or expired.',
    };
  }

  if (input.user.role !== input.claimRole) {
    return {
      valid: false,
      httpStatus: 401,
      reason: 'role_changed',
      code: 'SESSION_REVOKED',
      message: 'Account role changed; reconnect with a fresh session token.',
    };
  }

  return { valid: true };
}

export function normalizeOriginString(rawOrigin: string | undefined): string | null {
  if (!rawOrigin) {
    return null;
  }
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === 'null') {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isSocketOriginAllowed(
  rawOriginHeader: string | undefined,
  allowedOrigins: readonly string[],
  options: { requireOriginHeader?: boolean } = {},
): boolean {
  if (rawOriginHeader === undefined) {
    return !(options.requireOriginHeader ?? false);
  }
  const normalized = normalizeOriginString(rawOriginHeader);
  if (!normalized) {
    return false;
  }
  return allowedOrigins.includes(normalized);
}

export function resolveOrderRoomParticipants(input: {
  orderCustomerId: string;
  orderCurrentAssignmentId: string | null;
  orderDeliveryPartnerId: string | null;
  requestedAssignmentId: string;
  actorUserId: string;
  actorRole: UserRole;
  assignmentAuthorized?: boolean;
}): { allowed: true; room: string } | { allowed: false; reason: string } {
  // Admins observe operational orders via admin:operations / REST views and do not enter private customer-courier assignment rooms.
  if (input.actorRole === 'admin') {
    return {
      allowed: false,
      reason: 'Administrators are not participants in private order assignment rooms.',
    };
  }

  // Stage 11 owns DeliveryAssignment records; Stage 10 requires an active, matching assignment link.
  if (
    !input.orderCurrentAssignmentId ||
    input.orderCurrentAssignmentId !== input.requestedAssignmentId
  ) {
    return {
      allowed: false,
      reason: 'Order does not have an active matching assignment.',
    };
  }

  if (input.assignmentAuthorized === false) {
    return {
      allowed: false,
      reason: 'Assignment authorization check failed.',
    };
  }

  const isOwningCustomer =
    input.actorRole === 'customer' && input.orderCustomerId === input.actorUserId;
  const isAssignedCourier =
    input.actorRole === 'delivery' &&
    input.orderDeliveryPartnerId !== null &&
    input.orderDeliveryPartnerId === input.actorUserId;

  if (!isOwningCustomer && !isAssignedCourier) {
    return {
      allowed: false,
      reason: 'Actor is not the owning customer or assigned courier for this order assignment.',
    };
  }

  // Fail closed unless an explicit assignment authorization hook confirms the active assignment or caller passes Stage 11 fixture verification.
  if (input.assignmentAuthorized !== true) {
    return {
      allowed: false,
      reason: 'Live assignment verification is unavailable prior to Stage 11 dispatch activation.',
    };
  }

  return {
    allowed: true,
    room: buildAssignmentRoom(input.requestedAssignmentId),
  };
}
