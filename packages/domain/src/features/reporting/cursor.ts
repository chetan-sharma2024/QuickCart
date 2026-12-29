import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { canonicalJsonStringify, type AdminCourierEarningsSort } from '@quickcart/contracts';
import type {
  AdminCourierEarningsCursorPosition,
  CourierCompletedAssignmentCursor,
} from '@quickcart/persistence';
import { ReportingDomainError } from './errors.js';

export function computeReportingFilterDigest(filters: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(filters), 'utf8')
    .digest('base64url')
    .slice(0, 16);
}

function throwInvalidReportingCursor(): never {
  throw new ReportingDomainError({
    httpStatus: 400,
    code: 'CURSOR_INVALID',
    message: 'Pagination cursor is invalid or does not match active filters.',
    details: [
      {
        field: 'cursor',
        code: 'CURSOR_INVALID',
        message: 'Reload the first page without the stale cursor.',
      },
    ],
  });
}

export function encodeCourierHistoryCursor(
  pos: { completedAt: Date; id: Types.ObjectId },
  filterHash: string,
): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      fh: filterHash,
      ts: pos.completedAt.getTime(),
      id: pos.id.toHexString(),
    }),
    'utf8',
  ).toString('base64url');
}

export function decodeCourierHistoryCursor(
  raw: string,
  expectedFilterHash: string,
): CourierCompletedAssignmentCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw.trim(), 'base64url').toString('utf8'));
  } catch {
    throwInvalidReportingCursor();
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throwInvalidReportingCursor();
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
    throwInvalidReportingCursor();
  }

  return {
    completedAt: new Date(obj.ts),
    id: new Types.ObjectId(obj.id),
  };
}

export function encodeAdminCourierEarningsCursor(
  row: {
    courierId: Types.ObjectId;
    earnedMinor: number;
    completedCount: number;
    nameLower: string;
  },
  sort: AdminCourierEarningsSort,
  filterHash: string,
): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      fh: filterHash,
      sort,
      earnedMinor: row.earnedMinor,
      completedCount: row.completedCount,
      nameLower: row.nameLower,
      id: row.courierId.toHexString(),
    }),
    'utf8',
  ).toString('base64url');
}

export function decodeAdminCourierEarningsCursor(
  raw: string,
  expectedSort: AdminCourierEarningsSort,
  expectedFilterHash: string,
): AdminCourierEarningsCursorPosition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw.trim(), 'base64url').toString('utf8'));
  } catch {
    throwInvalidReportingCursor();
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throwInvalidReportingCursor();
  }

  const obj = parsed as Record<string, unknown>;
  if (
    obj.v !== 1 ||
    obj.fh !== expectedFilterHash ||
    obj.sort !== expectedSort ||
    typeof obj.id !== 'string' ||
    !Types.ObjectId.isValid(obj.id) ||
    typeof obj.earnedMinor !== 'number' ||
    !Number.isSafeInteger(obj.earnedMinor) ||
    typeof obj.completedCount !== 'number' ||
    !Number.isSafeInteger(obj.completedCount) ||
    typeof obj.nameLower !== 'string'
  ) {
    throwInvalidReportingCursor();
  }

  return {
    sort: expectedSort,
    earnedMinor: obj.earnedMinor,
    completedCount: obj.completedCount,
    nameLower: obj.nameLower,
    courierId: new Types.ObjectId(obj.id),
  };
}
