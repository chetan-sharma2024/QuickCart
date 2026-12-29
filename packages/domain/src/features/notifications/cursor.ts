import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { canonicalJsonStringify } from '@quickcart/contracts';
import type { NotificationsCursorPosition } from '@quickcart/persistence';
import { NotificationsDomainError } from './errors.js';

export function computeNotificationsFilterDigest(filters: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(filters), 'utf8')
    .digest('base64url')
    .slice(0, 16);
}

function throwInvalidNotificationsCursor(): never {
  throw new NotificationsDomainError({
    httpStatus: 400,
    code: 'CURSOR_INVALID',
    message: 'Notification pagination cursor is invalid or does not match active filters.',
    details: [
      {
        field: 'cursor',
        code: 'CURSOR_INVALID',
        message: 'Reload the first page of notifications without the stale cursor.',
      },
    ],
  });
}

export function encodeNotificationsCursor(
  pos: { createdAt: Date; id: Types.ObjectId },
  filterHash: string,
): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      fh: filterHash,
      ts: pos.createdAt.getTime(),
      id: pos.id.toHexString(),
    }),
    'utf8',
  ).toString('base64url');
}

export function decodeNotificationsCursor(
  raw: string,
  expectedFilterHash: string,
): NotificationsCursorPosition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw.trim(), 'base64url').toString('utf8'));
  } catch {
    throwInvalidNotificationsCursor();
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throwInvalidNotificationsCursor();
  }

  const obj = parsed as Record<string, unknown>;
  if (
    obj.v !== 1 ||
    obj.fh !== expectedFilterHash ||
    typeof obj.ts !== 'number' ||
    !Number.isFinite(obj.ts) ||
    typeof obj.id !== 'string' ||
    !Types.ObjectId.isValid(obj.id)
  ) {
    throwInvalidNotificationsCursor();
  }

  return {
    createdAt: new Date(obj.ts),
    id: new Types.ObjectId(obj.id),
  };
}
