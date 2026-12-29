import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { canonicalJsonStringify } from '@quickcart/contracts';
import { AuditRecoveryDomainError } from './errors.js';

export interface DecodedAuditCursor {
  occurredAt: Date;
  id: Types.ObjectId;
}

export interface DecodedRecoveryCursor {
  ts: number;
  kind: string;
  id: string;
}

function throwInvalidCursorError(): never {
  throw new AuditRecoveryDomainError({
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

export function computeAuditFilterDigest(filters: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(filters), 'utf8')
    .digest('base64url')
    .slice(0, 16);
}

export function encodeAuditCursor(
  pos: { occurredAt: Date; id: Types.ObjectId | string },
  filterHash: string,
): string {
  const idHex = typeof pos.id === 'string' ? pos.id : pos.id.toHexString();
  return Buffer.from(
    JSON.stringify({
      v: 1,
      fh: filterHash,
      ts: pos.occurredAt.getTime(),
      id: idHex,
    }),
    'utf8',
  ).toString('base64url');
}

export function decodeAuditCursor(raw: string, expectedFilterHash: string): DecodedAuditCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw.trim(), 'base64url').toString('utf8'));
  } catch {
    throwInvalidCursorError();
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throwInvalidCursorError();
  }

  const obj = parsed as Record<string, unknown>;
  if (
    obj['v'] !== 1 ||
    obj['fh'] !== expectedFilterHash ||
    typeof obj['ts'] !== 'number' ||
    !Number.isFinite(obj['ts']) ||
    typeof obj['id'] !== 'string' ||
    !Types.ObjectId.isValid(obj['id'])
  ) {
    throwInvalidCursorError();
  }

  const occurredAt = new Date(obj['ts']);
  if (Number.isNaN(occurredAt.getTime())) {
    throwInvalidCursorError();
  }

  return {
    occurredAt,
    id: new Types.ObjectId(obj['id']),
  };
}

export function computeRecoveryFilterDigest(filters: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(filters), 'utf8')
    .digest('base64url')
    .slice(0, 16);
}

export function encodeRecoveryCursor(
  pos: { ts: number; kind: string; id: string },
  filterHash: string,
): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      fh: filterHash,
      ts: pos.ts,
      k: pos.kind,
      id: pos.id,
    }),
    'utf8',
  ).toString('base64url');
}

export function decodeRecoveryCursor(
  raw: string,
  expectedFilterHash: string,
): DecodedRecoveryCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw.trim(), 'base64url').toString('utf8'));
  } catch {
    throwInvalidCursorError();
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throwInvalidCursorError();
  }

  const obj = parsed as Record<string, unknown>;
  if (
    obj['v'] !== 1 ||
    obj['fh'] !== expectedFilterHash ||
    typeof obj['ts'] !== 'number' ||
    !Number.isFinite(obj['ts']) ||
    typeof obj['k'] !== 'string' ||
    obj['k'].length === 0 ||
    typeof obj['id'] !== 'string' ||
    !Types.ObjectId.isValid(obj['id'])
  ) {
    throwInvalidCursorError();
  }

  return {
    ts: obj['ts'],
    kind: obj['k'],
    id: obj['id'],
  };
}
