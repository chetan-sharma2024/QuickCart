import crypto from 'node:crypto';
import { Types } from 'mongoose';
import {
  canonicalJsonStringify,
  type AdminProductSort,
  type PublicProductSort,
} from '@quickcart/contracts';
import type {
  CategoryCursorPosition,
  GroceryCursorPosition,
  InventoryMovementCursorPosition,
} from '@quickcart/persistence';
import { CatalogDomainError } from './errors.js';

export function computeCatalogFilterDigest(filters: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(canonicalJsonStringify(filters), 'utf8')
    .digest('base64url')
    .slice(0, 16);
}

function throwInvalidCursor(): never {
  throw new CatalogDomainError({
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

function encodeJsonCursor(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeJsonCursor(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(Buffer.from(raw.trim(), 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throwInvalidCursor();
    }
    return parsed as Record<string, unknown>;
  } catch {
    throwInvalidCursor();
  }
}

export function encodeCategoryCursor(
  pos: { sortOrder: number; id: Types.ObjectId },
  filterHash: string,
): string {
  return encodeJsonCursor({
    v: 1,
    fh: filterHash,
    so: pos.sortOrder,
    id: pos.id.toHexString(),
  });
}

export function decodeCategoryCursor(
  raw: string,
  expectedFilterHash: string,
): CategoryCursorPosition {
  const obj = decodeJsonCursor(raw);
  if (
    obj.v !== 1 ||
    obj.fh !== expectedFilterHash ||
    typeof obj.so !== 'number' ||
    !Number.isSafeInteger(obj.so) ||
    typeof obj.id !== 'string' ||
    !Types.ObjectId.isValid(obj.id)
  ) {
    throwInvalidCursor();
  }
  return {
    sortOrder: obj.so,
    id: new Types.ObjectId(obj.id),
  };
}

export function encodeProductCursor(
  pos: {
    sort: PublicProductSort | AdminProductSort;
    id: Types.ObjectId;
    createdAt: Date;
    priceMinor: number;
    name: string;
    onHand: number;
  },
  filterHash: string,
): string {
  const base: Record<string, unknown> = {
    v: 1,
    fh: filterHash,
    sort: pos.sort,
    id: pos.id.toHexString(),
  };

  if (
    pos.sort === 'priceAsc' ||
    pos.sort === 'priceDesc' ||
    pos.sort === 'price_asc' ||
    pos.sort === 'price_desc'
  ) {
    base.pm = pos.priceMinor;
  } else if (pos.sort === 'name' || pos.sort === 'name_asc') {
    base.nm = pos.name;
  } else if (pos.sort === 'stock_asc') {
    base.oh = pos.onHand;
  } else {
    base.ts = pos.createdAt.getTime();
  }

  return encodeJsonCursor(base);
}

export function decodeProductCursor(
  raw: string,
  expectedSort: PublicProductSort | AdminProductSort,
  expectedFilterHash: string,
): GroceryCursorPosition {
  const obj = decodeJsonCursor(raw);
  if (
    obj.v !== 1 ||
    obj.fh !== expectedFilterHash ||
    obj.sort !== expectedSort ||
    typeof obj.id !== 'string' ||
    !Types.ObjectId.isValid(obj.id)
  ) {
    throwInvalidCursor();
  }

  const id = new Types.ObjectId(obj.id);
  if (
    expectedSort === 'priceAsc' ||
    expectedSort === 'priceDesc' ||
    expectedSort === 'price_asc' ||
    expectedSort === 'price_desc'
  ) {
    if (typeof obj.pm !== 'number' || !Number.isSafeInteger(obj.pm) || obj.pm <= 0) {
      throwInvalidCursor();
    }
    return { id, priceMinor: obj.pm };
  }
  if (expectedSort === 'name' || expectedSort === 'name_asc') {
    if (typeof obj.nm !== 'string' || obj.nm.length === 0) {
      throwInvalidCursor();
    }
    return { id, name: obj.nm };
  }
  if (expectedSort === 'stock_asc') {
    if (typeof obj.oh !== 'number' || !Number.isSafeInteger(obj.oh) || obj.oh < 0) {
      throwInvalidCursor();
    }
    return { id, onHand: obj.oh };
  }

  if (typeof obj.ts !== 'number' || !Number.isFinite(obj.ts)) {
    throwInvalidCursor();
  }
  return { id, createdAtMs: obj.ts };
}

export function encodeInventoryHistoryCursor(
  pos: { occurredAt: Date; id: Types.ObjectId },
  filterHash: string,
): string {
  return encodeJsonCursor({
    v: 1,
    fh: filterHash,
    ts: pos.occurredAt.getTime(),
    id: pos.id.toHexString(),
  });
}

export function decodeInventoryHistoryCursor(
  raw: string,
  expectedFilterHash: string,
): InventoryMovementCursorPosition {
  const obj = decodeJsonCursor(raw);
  if (
    obj.v !== 1 ||
    obj.fh !== expectedFilterHash ||
    typeof obj.ts !== 'number' ||
    !Number.isFinite(obj.ts) ||
    typeof obj.id !== 'string' ||
    !Types.ObjectId.isValid(obj.id)
  ) {
    throwInvalidCursor();
  }
  return {
    occurredAtMs: obj.ts,
    id: new Types.ObjectId(obj.id),
  };
}
