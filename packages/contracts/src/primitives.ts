import { z } from 'zod';

const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const E164_REGEX = /^\+[1-9]\d{7,14}$/;
const ISO_CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const ObjectIdSchema = z
  .string()
  .trim()
  .regex(OBJECT_ID_REGEX, 'Expected a 24-character hexadecimal ObjectId');
export type ObjectIdString = z.infer<typeof ObjectIdSchema>;
export type Id = ObjectIdString;

export const IsoDateSchema = z.iso.datetime({
  error: 'Expected a valid UTC ISO-8601 datetime string ending in Z',
});
export type IsoDate = z.infer<typeof IsoDateSchema>;

export const IsoCalendarDateSchema = z
  .string()
  .trim()
  .regex(ISO_CALENDAR_DATE_REGEX, 'Expected YYYY-MM-DD calendar date')
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }, 'Invalid calendar date');
export type IsoCalendarDate = z.infer<typeof IsoCalendarDateSchema>;

export const MinorUnitsSchema = z
  .number()
  .int('Minor currency amount must be an integer')
  .min(0, 'Minor currency amount must be non-negative')
  .max(Number.MAX_SAFE_INTEGER, 'Minor currency amount exceeds safe integer range')
  .refine(Number.isSafeInteger, 'Minor currency amount must be a safe integer');
export type Minor = z.infer<typeof MinorUnitsSchema>;

export const PositiveMinorUnitsSchema = z
  .number()
  .int('Minor currency amount must be an integer')
  .min(1, 'Minor currency amount must be positive')
  .max(Number.MAX_SAFE_INTEGER, 'Minor currency amount exceeds safe integer range')
  .refine(Number.isSafeInteger, 'Minor currency amount must be a safe integer');
export type PositiveMinor = z.infer<typeof PositiveMinorUnitsSchema>;

export const SignedMinorDeltaSchema = z
  .number()
  .int('Minor delta must be an integer')
  .refine(Number.isSafeInteger, 'Minor delta must be a safe integer');
export type SignedMinorDelta = z.infer<typeof SignedMinorDeltaSchema>;

export const QuantitySchema = z
  .number()
  .int('Quantity must be an integer')
  .min(1, 'Quantity must be at least 1')
  .max(Number.MAX_SAFE_INTEGER, 'Quantity exceeds safe integer range')
  .refine(Number.isSafeInteger, 'Quantity must be a safe integer');
export type Qty = z.infer<typeof QuantitySchema>;

export const StockCountSchema = z
  .number()
  .int('Stock count must be an integer')
  .min(0, 'Stock count cannot be negative')
  .max(Number.MAX_SAFE_INTEGER, 'Stock count exceeds safe integer range')
  .refine(Number.isSafeInteger, 'Stock count must be a safe integer');
export type StockCount = z.infer<typeof StockCountSchema>;

export const VersionSchema = z
  .number()
  .int('Version must be an integer')
  .min(0, 'Version cannot be negative')
  .max(Number.MAX_SAFE_INTEGER, 'Version exceeds safe integer range')
  .refine(Number.isSafeInteger, 'Version must be a safe integer');
export type Version = z.infer<typeof VersionSchema>;

export const ExpectedVersionBodySchema = z.strictObject({
  expectedVersion: VersionSchema,
});
export type ExpectedVersionBody = z.infer<typeof ExpectedVersionBodySchema>;

export function trimmedStringSchema(min: number, max: number, label = 'Value') {
  return z
    .string()
    .trim()
    .min(min, `${label} must be at least ${min} characters`)
    .max(max, `${label} must be at most ${max} characters`);
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export const EmailSchema = z
  .string()
  .trim()
  .min(3)
  .max(254)
  .pipe(z.email('Expected a valid email address'))
  .transform(normalizeEmail);
export type NormalizedEmail = z.infer<typeof EmailSchema>;

export function normalizeSku(raw: string): string {
  return raw
    .trim()
    .replace(/\s*-\s*|\s+/g, '-')
    .toUpperCase();
}

export const SkuSchema = z
  .string()
  .trim()
  .min(1, 'SKU is required')
  .max(64, 'SKU must be at most 64 characters')
  .transform(normalizeSku);
export type NormalizedSku = z.infer<typeof SkuSchema>;

export function normalizeCategoryKey(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export const SlugSchema = z
  .string()
  .trim()
  .min(1, 'Slug is required')
  .max(100, 'Slug must be at most 100 characters')
  .regex(SLUG_REGEX, 'Slug must contain lowercase letters, numbers, and single hyphens only');
export type Slug = z.infer<typeof SlugSchema>;

export const PhoneE164Schema = z
  .string()
  .trim()
  .regex(E164_REGEX, 'Phone number must follow E.164 format (e.g. +919876543210)');
export type PhoneE164 = z.infer<typeof PhoneE164Schema>;

export const GeoPointSchema = z
  .strictObject({
    type: z.literal('Point'),
    coordinates: z.tuple([
      z
        .number()
        .finite()
        .min(-180, 'Longitude must be >= -180')
        .max(180, 'Longitude must be <= 180'),
      z.number().finite().min(-90, 'Latitude must be >= -90').max(90, 'Latitude must be <= 90'),
    ]),
  })
  .refine(
    (point) => !(point.coordinates[0] === 0 && point.coordinates[1] === 0),
    'Sentinel coordinate [0, 0] is rejected; supply confirmed coordinates or omit/null field',
  );
export type GeoPoint = z.infer<typeof GeoPointSchema>;

export function toLeafletLatLng(point: GeoPoint): readonly [number, number] {
  return [point.coordinates[1], point.coordinates[0]] as const;
}

export function toGeoPoint(lat: number, lng: number): GeoPoint {
  return GeoPointSchema.parse({
    type: 'Point',
    coordinates: [lng, lat],
  });
}

export function hasForbiddenOperatorKey(input: unknown): boolean {
  if (input === null || typeof input !== 'object') {
    return false;
  }
  if (Array.isArray(input)) {
    return input.some((item) => hasForbiddenOperatorKey(item));
  }
  for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
    if (
      key.startsWith('$') ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      return true;
    }
    if (hasForbiddenOperatorKey(val)) {
      return true;
    }
  }
  return false;
}
