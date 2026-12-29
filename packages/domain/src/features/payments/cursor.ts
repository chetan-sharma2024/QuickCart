import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { canonicalJsonStringify } from '@quickcart/contracts';
import type { PaymentCursorPosition } from '@quickcart/persistence';
import { PaymentsDomainError } from './errors.js';

export function computePaymentFilterDigest(filters: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(filters), 'utf8')
    .digest('base64url')
    .slice(0, 16);
}

function throwInvalidPaymentCursor(): never {
  throw new PaymentsDomainError({
    httpStatus: 400,
    code: 'CURSOR_INVALID',
    message: 'Pagination cursor is invalid or does not match the active filters.',
    details: [
      {
        field: 'cursor',
        code: 'CURSOR_INVALID',
        message: 'Reload the first page without the stale cursor.',
      },
    ],
  });
}

export function encodePaymentCursor(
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

export function decodePaymentCursor(
  raw: string,
  expectedFilterHash: string,
): PaymentCursorPosition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw.trim(), 'base64url').toString('utf8'));
  } catch {
    throwInvalidPaymentCursor();
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throwInvalidPaymentCursor();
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
    throwInvalidPaymentCursor();
  }

  return {
    createdAtMs: obj.ts,
    id: new Types.ObjectId(obj.id),
  };
}
