import type { UserRole, UserStatus } from '@quickcart/contracts';
import { NotificationsDomainError } from './errors.js';

export interface NotificationActorSnapshot {
  role: UserRole;
  status: UserStatus;
}

const FORBIDDEN_SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:delivery|verification|handover)\s*otp\b/i,
  /\botp\s*[:#=-]\s*\d{4,8}\b/i,
  /\bsk_(?:live|test)_[a-zA-Z0-9]{10,}\b/,
  /\bwhsec_[a-zA-Z0-9]{10,}\b/,
  /mongodb(?:\+srv)?:\/\//i,
  /\+\d{8,15}\b/,
];

export function hasForbiddenNotificationText(text: string): boolean {
  if (!text) {
    return false;
  }
  return FORBIDDEN_SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

export function assertSafeNotificationText(input: { title: string; body: string }): void {
  if (hasForbiddenNotificationText(input.title) || hasForbiddenNotificationText(input.body)) {
    throw new NotificationsDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: 'Notification text contains restricted sensitive content.',
    });
  }
}

export function assertActiveNotificationActor(
  user: NotificationActorSnapshot | null,
): asserts user is NotificationActorSnapshot {
  if (!user) {
    throw new NotificationsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  if (user.status === 'Suspended') {
    throw new NotificationsDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Your account is suspended.',
    });
  }

  if (user.status !== 'Active') {
    throw new NotificationsDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_NOT_ACTIVE',
      message: 'Account activation must be completed before accessing notifications.',
    });
  }

  if (user.role !== 'customer' && user.role !== 'admin' && user.role !== 'delivery') {
    throw new NotificationsDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Notifications access denied for this role.',
    });
  }
}
