import { z } from 'zod';
import { VersionSchema, type Version } from './primitives.js';

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
const IDEMPOTENCY_KEY_REGEX = /^[\x21-\x7E]{16,128}$/;

export const IdempotencyKeySchema = z
  .string()
  .trim()
  .regex(
    IDEMPOTENCY_KEY_REGEX,
    'Idempotency-Key must be 16-128 visible ASCII characters with no whitespace',
  );
export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>;

function sortJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((entry) => (entry === undefined ? null : sortJsonValue(entry)));
  }

  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  const keys = Object.keys(record).sort();
  for (const key of keys) {
    const val = record[key];
    if (val !== undefined) {
      sorted[key] = sortJsonValue(val);
    }
  }
  return sorted;
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(sortJsonValue(value));
}

export async function computePayloadHash(value: unknown): Promise<string> {
  const canonical = canonicalJsonStringify(value);
  const encoded = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export interface VersionConflictResult {
  matched: boolean;
  expectedVersion: Version;
  currentVersion: Version;
}

export function checkExpectedVersion(
  expectedVersion: unknown,
  currentVersion: Version,
): VersionConflictResult {
  const parsedExpected = VersionSchema.parse(expectedVersion);
  const parsedCurrent = VersionSchema.parse(currentVersion);
  return {
    matched: parsedExpected === parsedCurrent,
    expectedVersion: parsedExpected,
    currentVersion: parsedCurrent,
  };
}
