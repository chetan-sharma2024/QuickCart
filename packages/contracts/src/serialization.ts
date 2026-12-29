import { IsoDateSchema, ObjectIdSchema, type IsoDate, type ObjectIdString } from './primitives.js';

export interface ObjectIdLike {
  toHexString(): string;
}

export function serializeObjectId(value: string | ObjectIdLike): ObjectIdString {
  const hex = typeof value === 'string' ? value : value.toHexString();
  return ObjectIdSchema.parse(hex);
}

export function serializeUtcDate(value: Date | string): IsoDate {
  const iso = value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  return IsoDateSchema.parse(iso);
}

export function serializeNullableUtcDate(value: Date | string | null | undefined): IsoDate | null {
  if (value === null || value === undefined) {
    return null;
  }
  return serializeUtcDate(value);
}

export function addSafeMinor(a: number, b: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) {
    throw new RangeError('Minor currency operands must be safe integers');
  }
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    throw new RangeError('Minor currency sum exceeds safe integer bounds');
  }
  return sum;
}

export function multiplySafeMinor(unitPriceMinor: number, quantity: number): number {
  if (
    !Number.isSafeInteger(unitPriceMinor) ||
    unitPriceMinor < 0 ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1
  ) {
    throw new RangeError('Price and quantity must be valid non-negative/positive safe integers');
  }
  const product = unitPriceMinor * quantity;
  if (!Number.isSafeInteger(product)) {
    throw new RangeError('Line total minor exceeds safe integer bounds');
  }
  return product;
}

export function escapeRegexLiteral(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
