import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { canonicalJsonStringify } from '@quickcart/contracts';
import type { OrderCursorPosition } from '@quickcart/persistence';
import { CheckoutDomainError } from './errors.js';

export function computeOrderFilterDigest(filters: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(filters), 'utf8')
    .digest('base64url')
    .slice(0, 16);
}

function throwInvalidOrderCursor(): never {
  throw new CheckoutDomainError({
    httpStatus: 400,
    code: 'CURSOR_INVALID',
    message: 'Pagination cursor is invalid or does not match the active filters.',
    details: [
      {
        field: 'cursor',
        code: 'CURSOR_INVALID',
        message: 'Reload the first page of orders without the stale cursor.',
      },
    ],
  });
}

export function encodeOrderCursor(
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

export function decodeOrderCursor(raw: string, expectedFilterHash: string): OrderCursorPosition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw.trim(), 'base64url').toString('utf8'));
  } catch {
    throwInvalidOrderCursor();
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throwInvalidOrderCursor();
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
    throwInvalidOrderCursor();
  }

  return {
    createdAtMs: obj.ts,
    id: new Types.ObjectId(obj.id),
  };
}
