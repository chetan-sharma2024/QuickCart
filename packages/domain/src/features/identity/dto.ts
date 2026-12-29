import type { UserAdmin, UserSelf } from '@quickcart/contracts';
import { isUserOnline, type UserRecord } from '@quickcart/persistence';

export function toUserSelfDto(
  user: UserRecord & { passwordHash?: string },
  options: {
    googleLinked: boolean;
    hasPassword: boolean;
  },
): UserSelf {
  return {
    id: user._id.toHexString(),
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    emailVerifiedAt: user.emailVerifiedAt ? user.emailVerifiedAt.toISOString() : null,
    phone: user.phone ?? null,
    phoneVerifiedAt: user.phoneVerifiedAt ? user.phoneVerifiedAt.toISOString() : null,
    avatarUrl: user.avatarUrl ?? null,
    googleLinked: options.googleLinked,
    hasPassword: options.hasPassword,
    isAvailable: user.isAvailable,
    ...(user.defaultDeliveryAddress
      ? {
          defaultDeliveryAddress: {
            line1: user.defaultDeliveryAddress.line1,
            ...(user.defaultDeliveryAddress.line2 ? { line2: user.defaultDeliveryAddress.line2 } : {}),
            ...(user.defaultDeliveryAddress.landmark
              ? { landmark: user.defaultDeliveryAddress.landmark }
              : {}),
            city: user.defaultDeliveryAddress.city,
            state: user.defaultDeliveryAddress.state,
            postalCode: user.defaultDeliveryAddress.postalCode,
            ...(user.defaultDeliveryAddress.deliveryInstructions
              ? { deliveryInstructions: user.defaultDeliveryAddress.deliveryInstructions }
              : {}),
          },
        }
      : {}),
    ...(user.defaultDeliveryLocation
      ? {
          defaultDeliveryLocation: {
            type: 'Point' as const,
            coordinates: [
              user.defaultDeliveryLocation.coordinates[0],
              user.defaultDeliveryLocation.coordinates[1],
            ] as [number, number],
          },
        }
      : {}),
    version: user.version,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

export function toUserAdminDto(
  user: UserRecord,
  options: {
    now: Date;
    heartbeatCutoffSeconds: number;
  },
): UserAdmin {
  return {
    id: user._id.toHexString(),
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    emailVerifiedAt: user.emailVerifiedAt ? user.emailVerifiedAt.toISOString() : null,
    phone: user.phone ?? null,
    phoneVerifiedAt: user.phoneVerifiedAt ? user.phoneVerifiedAt.toISOString() : null,
    avatarUrl: user.avatarUrl ?? null,
    isAvailable: user.isAvailable,
    isOnline: isUserOnline(
      user.lastSeenAt,
      user.status,
      options.now,
      options.heartbeatCutoffSeconds,
    ),
    activeOrderId: user.activeOrderId ? user.activeOrderId.toHexString() : null,
    activeAssignmentId: user.activeAssignmentId ? user.activeAssignmentId.toHexString() : null,
    hasActiveTripLock: Boolean(user.activeOrderId || user.activeAssignmentId),
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    lastSeenAt: user.lastSeenAt ? user.lastSeenAt.toISOString() : null,
    activatedAt: user.activatedAt ? user.activatedAt.toISOString() : null,
    suspendedAt: user.suspendedAt ? user.suspendedAt.toISOString() : null,
    suspensionReason: user.suspensionReason ?? null,
    version: user.version,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}
