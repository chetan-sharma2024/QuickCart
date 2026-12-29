import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { canonicalJsonStringify } from '@quickcart/contracts';
import type {
  AdminDispatchCursorPosition,
  DispatchOfferCursorPosition,
} from '@quickcart/persistence';

export function computeDispatchFilterDigest(filters: Record<string, string | number>): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(filters), 'utf8')
    .digest('hex')
    .slice(0, 16);
}

export function encodeAdminDispatchCursor(
  pos: { createdAt: Date; id: Types.ObjectId },
  filterDigest: string,
): string {
  return Buffer.from(
    JSON.stringify({
      t: pos.createdAt.getTime(),
      id: pos.id.toHexString(),
      f: filterDigest,
    }),
    'utf8',
  ).toString('base64url');
}

export function decodeAdminDispatchCursor(
  rawCursor: string,
  expectedFilterDigest: string,
): AdminDispatchCursorPosition {
  const decoded = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8')) as {
    t?: unknown;
    id?: unknown;
    f?: unknown;
  };
  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    typeof decoded.t !== 'number' ||
    !Number.isSafeInteger(decoded.t) ||
    decoded.t <= 0 ||
    typeof decoded.id !== 'string' ||
    !Types.ObjectId.isValid(decoded.id) ||
    decoded.f !== expectedFilterDigest
  ) {
    throw new Error('Invalid dispatch cursor.');
  }
  return {
    createdAtMs: decoded.t,
    id: new Types.ObjectId(decoded.id),
  };
}

export function encodeOfferCursor(pos: { expiresAt: Date; id: Types.ObjectId }): string {
  return Buffer.from(
    JSON.stringify({
      e: pos.expiresAt.getTime(),
      id: pos.id.toHexString(),
    }),
    'utf8',
  ).toString('base64url');
}

export function decodeOfferCursor(rawCursor: string): DispatchOfferCursorPosition {
  const decoded = JSON.parse(Buffer.from(rawCursor, 'base64url').toString('utf8')) as {
    e?: unknown;
    id?: unknown;
  };
  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    typeof decoded.e !== 'number' ||
    !Number.isSafeInteger(decoded.e) ||
    decoded.e <= 0 ||
    typeof decoded.id !== 'string' ||
    !Types.ObjectId.isValid(decoded.id)
  ) {
    throw new Error('Invalid offer cursor.');
  }
  return {
    expiresAtMs: decoded.e,
    id: new Types.ObjectId(decoded.id),
  };
}
