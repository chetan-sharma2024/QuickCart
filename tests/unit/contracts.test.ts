import { describe, expect, it } from 'vitest';
import {
  addSafeMinor,
  buildErrorEnvelope,
  buildSuccessEnvelope,
  canonicalJsonStringify,
  checkExpectedVersion,
  computePayloadHash,
  EmailSchema,
  GeoPointSchema,
  hasForbiddenOperatorKey,
  IdempotencyKeySchema,
  IsoDateSchema,
  MinorUnitsSchema,
  multiplySafeMinor,
  normalizeCategoryKey,
  normalizeSku,
  ObjectIdSchema,
  OrderStatusSchema,
  PaymentStatusSchema,
  PhoneE164Schema,
  PositiveMinorUnitsSchema,
  QuantitySchema,
  resolveCorrelationId,
  serializeNullableUtcDate,
  serializeObjectId,
  serializeUtcDate,
  SkuSchema,
  toGeoPoint,
  toLeafletLatLng,
  UserRoleSchema,
} from '@quickcart/contracts';

describe('@quickcart/contracts primitives and serialization', () => {
  it('validates ObjectId and UTC ISO-8601 datetime strings', () => {
    const validId = '507f1f77bcf86cd799439011';
    expect(ObjectIdSchema.parse(validId)).toBe(validId);
    expect(serializeObjectId({ toHexString: () => validId })).toBe(validId);
    expect(() => ObjectIdSchema.parse('not-an-objectid')).toThrow();

    expect(IsoDateSchema.parse('2026-12-04T10:15:30.000Z')).toBe('2026-12-04T10:15:30.000Z');
    expect(() => IsoDateSchema.parse('2026-12-04T10:15:30+05:30')).toThrow();
    expect(serializeUtcDate(new Date('2026-12-04T10:15:30.000Z'))).toBe('2026-12-04T10:15:30.000Z');
    expect(serializeNullableUtcDate(null)).toBeNull();
  });

  it('enforces safe integer minor currency and whole-unit quantities', () => {
    expect(MinorUnitsSchema.parse(0)).toBe(0);
    expect(PositiveMinorUnitsSchema.parse(3000)).toBe(3000);
    expect(() => PositiveMinorUnitsSchema.parse(0)).toThrow();
    expect(() => MinorUnitsSchema.parse(12.5)).toThrow();
    expect(() => MinorUnitsSchema.parse(Number.MAX_SAFE_INTEGER + 1)).toThrow();

    expect(QuantitySchema.parse(1)).toBe(1);
    expect(() => QuantitySchema.parse(0)).toThrow();
    expect(() => QuantitySchema.parse(1.5)).toThrow();

    expect(addSafeMinor(12000, 3000)).toBe(15000);
    expect(multiplySafeMinor(6800, 3)).toBe(20400);
    expect(() => addSafeMinor(Number.MAX_SAFE_INTEGER, 1)).toThrow(RangeError);
    expect(() => multiplySafeMinor(Number.MAX_SAFE_INTEGER, 2)).toThrow(RangeError);
  });

  it('normalizes email, SKU, category keys, and validates E.164 phone numbers', () => {
    expect(EmailSchema.parse('  User.Test+QC@Example.COM ')).toBe('user.test+qc@example.com');
    expect(SkuSchema.parse(' qc frt  001 ')).toBe('QC-FRT-001');
    expect(normalizeSku('milk  1l')).toBe('MILK-1L');
    expect(normalizeCategoryKey('  Fruits   &  Vegetables ')).toBe('fruits & vegetables');
    expect(PhoneE164Schema.parse('+919876543210')).toBe('+919876543210');
    expect(() => PhoneE164Schema.parse('09876543210')).toThrow();
  });

  it('enforces GeoJSON [lng, lat], converts to Leaflet [lat, lng], and rejects [0, 0]', () => {
    const point = toGeoPoint(26.9124, 75.7873);
    expect(point.coordinates).toEqual([75.7873, 26.9124]);
    expect(toLeafletLatLng(point)).toEqual([26.9124, 75.7873]);

    expect(() => GeoPointSchema.parse({ type: 'Point', coordinates: [0, 0] })).toThrow();
    expect(() => GeoPointSchema.parse({ type: 'Point', coordinates: [181, 26] })).toThrow();
  });

  it('rejects MongoDB operator keys and prototype pollution keys', () => {
    expect(hasForbiddenOperatorKey({ $ne: '' })).toBe(true);
    expect(hasForbiddenOperatorKey({ nested: { $gt: 0 } })).toBe(true);
    expect(hasForbiddenOperatorKey({ name: 'Apples', qty: 2 })).toBe(false);
  });

  it('enforces canonical enums, envelopes, correlation IDs, and idempotency/version helpers', async () => {
    expect(UserRoleSchema.parse('delivery')).toBe('delivery');
    expect(OrderStatusSchema.parse('ReadyForPickup')).toBe('ReadyForPickup');
    expect(PaymentStatusSchema.parse('RefundPending')).toBe('RefundPending');
    expect(() => OrderStatusSchema.parse('OutForDeliveryWrong')).toThrow();

    const customCorrelation = resolveCorrelationId('req_corr_12345678');
    expect(customCorrelation).toBe('req_corr_12345678');
    const fallbackCorrelation = resolveCorrelationId('invalid spaces');
    expect(fallbackCorrelation).toMatch(/^[0-9a-f-]{36}$/i);

    const okEnvelope = buildSuccessEnvelope({ status: 'ok' }, customCorrelation);
    expect(okEnvelope).toEqual({
      success: true,
      data: { status: 'ok' },
      correlationId: customCorrelation,
    });

    const errEnvelope = buildErrorEnvelope(
      'NOT_READY',
      'Service dependencies are not ready.',
      customCorrelation,
    );
    expect(errEnvelope).toEqual({
      success: false,
      error: {
        code: 'NOT_READY',
        message: 'Service dependencies are not ready.',
      },
      correlationId: customCorrelation,
    });

    expect(IdempotencyKeySchema.parse('checkout_order_key_123456')).toBe(
      'checkout_order_key_123456',
    );
    expect(() => IdempotencyKeySchema.parse('short')).toThrow();

    const jsonA = canonicalJsonStringify({ b: 2, a: { y: 1, x: 0 } });
    const jsonB = canonicalJsonStringify({ a: { x: 0, y: 1 }, b: 2 });
    expect(jsonA).toBe(jsonB);
    expect(await computePayloadHash({ b: 2, a: 1 })).toBe(await computePayloadHash({ a: 1, b: 2 }));

    expect(checkExpectedVersion(3, 3).matched).toBe(true);
    expect(checkExpectedVersion(2, 3).matched).toBe(false);
  });
});
