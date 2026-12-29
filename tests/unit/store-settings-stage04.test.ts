import { describe, expect, it } from 'vitest';
import {
  GeoPointSchema,
  PublicStoreSettingsSchema,
  StoreSettingsViewSchema,
  UpdateStoreSettingsInputSchema,
  toGeoPoint,
  toLeafletLatLng,
} from '@quickcart/contracts';
import {
  calculateHaversineDistanceMeters,
  calculateOrderPricingForSubtotal,
  collectMergedStoreSettingsValidationErrors,
  evaluateDeliveryRadius,
  evaluateStoreOpenState,
  extractLocalDayAndMinute,
  isStripeProviderReady,
  isWithinBusinessHours,
  toPublicStoreSettingsDto,
  toStoreSettingsViewDto,
  validateSupportedStoreCurrency,
} from '@quickcart/domain';
import {
  computeSettingsDiff,
  minorToMajorInputString,
  parseMajorInputToMinor,
  timeStringToMinutes,
} from '../../apps/web/src/lib/client/store-format.js';

const JAIPUR_STORE_POINT = toGeoPoint(26.9124, 75.7873);

describe('Stage 04 Store Settings contracts & strict allowlists', () => {
  it('omits private operational fields from API-022 PublicStoreSettings DTO', () => {
    const publicDto = toPublicStoreSettingsDto(
      {
        storeKey: 'default',
        name: 'QuickCart Central',
        contactPhone: '+919876543210',
        contactEmail: 'store@quickcart.example',
        location: JAIPUR_STORE_POINT,
        deliveryRadiusMeters: 5000,
        currency: 'INR',
        timeZone: 'Asia/Kolkata',
        businessHours: [{ day: 1, startMinute: 540, endMinute: 1260 }],
        isOrderingEnabled: true,
        closedReason: undefined,
        minimumSubtotalMinor: 10000,
        deliveryFeeMinor: 3000,
        freeDeliveryThresholdMinor: 50000,
        enabledPaymentMethods: ['cod'],
        courierPayoutMinor: 4000,
        reservationMinutes: 30,
        offerMinutes: 5,
        staleLocationSeconds: 30,
        taxPolicyVersion: 'GST-2026-V1',
        version: 4,
        adminGuardVersion: 9,
        updatedBy: null,
        updatedAt: new Date('2026-12-06T06:00:00.000Z'),
      },
      // 2026-12-07 06:00Z == Monday 11:30 Asia/Kolkata
      new Date('2026-12-07T06:00:00.000Z'),
    );

    expect(PublicStoreSettingsSchema.safeParse(publicDto).success).toBe(true);
    expect(publicDto.isAcceptingOrders).toBe(true);
    const keys = Object.keys(publicDto);
    expect(keys).not.toContain('location');
    expect(keys).not.toContain('courierPayoutMinor');
    expect(keys).not.toContain('reservationMinutes');
    expect(keys).not.toContain('offerMinutes');
    expect(keys).not.toContain('staleLocationSeconds');
    expect(keys).not.toContain('taxPolicyVersion');
    expect(keys).not.toContain('version');
    expect(keys).not.toContain('adminGuardVersion');
    expect(keys).not.toContain('updatedBy');
  });

  it('omits adminGuardVersion and updatedBy from API-079/080 StoreSettingsView DTO', () => {
    const view = toStoreSettingsViewDto({
      storeKey: 'default',
      name: 'QuickCart Central',
      location: JAIPUR_STORE_POINT,
      deliveryRadiusMeters: 5000,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      businessHours: [{ day: 1, startMinute: 540, endMinute: 1260 }],
      isOrderingEnabled: true,
      minimumSubtotalMinor: 10000,
      deliveryFeeMinor: 3000,
      freeDeliveryThresholdMinor: 50000,
      enabledPaymentMethods: ['cod'],
      courierPayoutMinor: 4000,
      reservationMinutes: 30,
      offerMinutes: 5,
      staleLocationSeconds: 30,
      taxPolicyVersion: 'TAX-0',
      version: 2,
      adminGuardVersion: 5,
      updatedBy: null,
      updatedAt: new Date('2026-12-06T06:00:00.000Z'),
    });

    expect(StoreSettingsViewSchema.safeParse(view).success).toBe(true);
    const keys = Object.keys(view);
    expect(keys).not.toContain('adminGuardVersion');
    expect(keys).not.toContain('updatedBy');
  });

  it('rejects unknown keys, Mongo operators, and restricted fields on PATCH input', () => {
    expect(
      UpdateStoreSettingsInputSchema.safeParse({
        name: 'Updated Name',
        expectedVersion: 0,
      }).success,
    ).toBe(true);

    const restrictedPayloads = [
      { storeKey: 'other', expectedVersion: 0 },
      { adminGuardVersion: 2, expectedVersion: 0 },
      { updatedBy: '65f0c7d3b9a4a1b2c3d4e5f6', expectedVersion: 0 },
      { taxPolicyVersion: 'CUSTOM', expectedVersion: 0 },
      { version: 99, expectedVersion: 0 },
      { $set: { isOrderingEnabled: true }, expectedVersion: 0 },
      { unknownField: 'abc', expectedVersion: 0 },
      { enabledPaymentMethods: ['cod', 'cod'], expectedVersion: 0 },
    ];

    for (const payload of restrictedPayloads) {
      expect(UpdateStoreSettingsInputSchema.safeParse(payload).success).toBe(false);
    }
  });
});

describe('Stage 04 Business hours, IANA clock & store status evaluation', () => {
  const weekdaySlots = [{ day: 1, startMinute: 540, endMinute: 1260 }]; // Mon 09:00..21:00

  it('evaluates Asia/Kolkata local schedule inclusive start and exclusive end', () => {
    // 2026-12-07 is Monday
    // 08:59 IST = 03:29 UTC -> closed
    expect(
      isWithinBusinessHours(weekdaySlots, 'Asia/Kolkata', new Date('2026-12-07T03:29:00.000Z')),
    ).toBe(false);
    // 09:00 IST = 03:30 UTC -> open
    expect(
      isWithinBusinessHours(weekdaySlots, 'Asia/Kolkata', new Date('2026-12-07T03:30:00.000Z')),
    ).toBe(true);
    // 20:59 IST = 15:29 UTC -> open
    expect(
      isWithinBusinessHours(weekdaySlots, 'Asia/Kolkata', new Date('2026-12-07T15:29:00.000Z')),
    ).toBe(true);
    // 21:00 IST = 15:30 UTC -> closed (exclusive closing boundary)
    expect(
      isWithinBusinessHours(weekdaySlots, 'Asia/Kolkata', new Date('2026-12-07T15:30:00.000Z')),
    ).toBe(false);
  });

  it('handles split overnight intervals cleanly across midnight & DST zones', () => {
    const overnightSlots = [
      { day: 5, startMinute: 1320, endMinute: 1440 }, // Fri 22:00..24:00
      { day: 6, startMinute: 0, endMinute: 120 }, // Sat 00:00..02:00
    ];

    // 2026-12-04 is Friday in Asia/Kolkata:
    // 23:59 IST = 18:29 UTC -> Fri slot
    expect(
      isWithinBusinessHours(overnightSlots, 'Asia/Kolkata', new Date('2026-12-04T18:29:00.000Z')),
    ).toBe(true);
    // 00:00 Sat IST = 18:30 UTC -> Sat slot (no gap!)
    const midnightParts = extractLocalDayAndMinute(
      new Date('2026-12-04T18:30:00.000Z'),
      'Asia/Kolkata',
    );
    expect(midnightParts).toEqual({ day: 6, minute: 0 });
    expect(
      isWithinBusinessHours(overnightSlots, 'Asia/Kolkata', new Date('2026-12-04T18:30:00.000Z')),
    ).toBe(true);
    // 02:00 Sat IST = 20:30 UTC -> closed
    expect(
      isWithinBusinessHours(overnightSlots, 'Asia/Kolkata', new Date('2026-12-04T20:30:00.000Z')),
    ).toBe(false);

    // DST zone check: America/New_York EDT (UTC-4) vs EST (UTC-5)
    // 2026-10-29 Thursday 13:30Z = 09:30 EDT; 2026-11-05 Thursday 14:30Z = 09:30 EST
    expect(
      extractLocalDayAndMinute(new Date('2026-10-29T13:30:00.000Z'), 'America/New_York'),
    ).toEqual({ day: 4, minute: 570 });
    expect(
      extractLocalDayAndMinute(new Date('2026-11-05T14:30:00.000Z'), 'America/New_York'),
    ).toEqual({ day: 4, minute: 570 });
  });

  it('enforces unconfigured / manual pause / empty methods / outside hours precedence', () => {
    const openMonday = new Date('2026-12-07T06:00:00.000Z'); // Mon 11:30 IST

    expect(
      evaluateStoreOpenState(
        {
          location: undefined,
          isOrderingEnabled: true,
          businessHours: weekdaySlots,
          timeZone: 'Asia/Kolkata',
          enabledPaymentMethods: ['cod'],
        },
        openMonday,
      ),
    ).toMatchObject({ configured: false, storeStatus: 'UNCONFIGURED', isAcceptingOrders: false });

    expect(
      evaluateStoreOpenState(
        {
          location: JAIPUR_STORE_POINT,
          isOrderingEnabled: false,
          closedReason: 'Inventory audit',
          businessHours: weekdaySlots,
          timeZone: 'Asia/Kolkata',
          enabledPaymentMethods: ['cod'],
        },
        openMonday,
      ),
    ).toMatchObject({
      configured: true,
      storeStatus: 'PAUSED',
      isAcceptingOrders: false,
      closedReason: 'Inventory audit',
    });

    expect(
      evaluateStoreOpenState(
        {
          location: JAIPUR_STORE_POINT,
          isOrderingEnabled: true,
          businessHours: weekdaySlots,
          timeZone: 'Asia/Kolkata',
          enabledPaymentMethods: [],
        },
        openMonday,
      ),
    ).toMatchObject({ configured: true, storeStatus: 'PAUSED', isAcceptingOrders: false });

    expect(
      evaluateStoreOpenState(
        {
          location: JAIPUR_STORE_POINT,
          isOrderingEnabled: true,
          businessHours: weekdaySlots,
          timeZone: 'Asia/Kolkata',
          enabledPaymentMethods: ['cod'],
        },
        new Date('2026-12-07T16:00:00.000Z'), // Mon 21:30 IST
      ),
    ).toMatchObject({ configured: true, storeStatus: 'OUTSIDE_HOURS', isAcceptingOrders: false });

    expect(
      evaluateStoreOpenState(
        {
          location: JAIPUR_STORE_POINT,
          isOrderingEnabled: true,
          businessHours: weekdaySlots,
          timeZone: 'Asia/Kolkata',
          enabledPaymentMethods: ['cod'],
        },
        openMonday,
      ),
    ).toEqual({ configured: true, storeStatus: 'OPEN', isAcceptingOrders: true });
  });
});

describe('Stage 04 Haversine serviceability, pricing & client helpers', () => {
  it('validates GeoJSON [lng, lat] order, rejects [0, 0], and checks inclusive radius boundary', () => {
    expect(GeoPointSchema.safeParse({ type: 'Point', coordinates: [0, 0] }).success).toBe(false);
    expect(GeoPointSchema.safeParse({ type: 'Point', coordinates: [181, 26] }).success).toBe(false);
    expect(GeoPointSchema.safeParse({ type: 'Point', coordinates: [75, -91] }).success).toBe(false);

    const leafletLatLng = toLeafletLatLng(JAIPUR_STORE_POINT);
    expect(leafletLatLng).toEqual([26.9124, 75.7873]);
    expect(toGeoPoint(leafletLatLng[0], leafletLatLng[1])).toEqual(JAIPUR_STORE_POINT);

    // Zero distance at identical point
    const samePointEval = evaluateDeliveryRadius(JAIPUR_STORE_POINT, JAIPUR_STORE_POINT, 5000);
    expect(samePointEval.serviceable).toBe(true);
    expect(samePointEval.distanceMeters).toBe(0);

    // Compute exact offset due north so distance sits ~4,995m vs ~5,005m
    const metersPerDegreeLat = (Math.PI / 180) * 6_371_000;
    const latAt4995m = 26.9124 + 4995 / metersPerDegreeLat;
    const latAt5005m = 26.9124 + 5005 / metersPerDegreeLat;

    const insideEval = evaluateDeliveryRadius(
      JAIPUR_STORE_POINT,
      toGeoPoint(latAt4995m, 75.7873),
      5000,
    );
    expect(insideEval.serviceable).toBe(true);
    expect(insideEval.distanceMeters).toBeLessThanOrEqual(5000);

    const outsideEval = evaluateDeliveryRadius(
      JAIPUR_STORE_POINT,
      toGeoPoint(latAt5005m, 75.7873),
      5000,
    );
    expect(outsideEval.serviceable).toBe(false);
    expect(outsideEval.distanceMeters).toBeGreaterThan(5000);

    // Exact Haversine sanity: 1 degree latitude ~ 111.195 km
    const oneDegNorth = calculateHaversineDistanceMeters(toGeoPoint(26, 75), toGeoPoint(27, 75));
    expect(oneDegNorth).toBeGreaterThan(111_000);
    expect(oneDegNorth).toBeLessThan(111_400);
  });

  it('computes integer minor-unit fees, free delivery threshold, and zero tax without floating-point drift', () => {
    const settings = {
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      minimumSubtotalMinor: 10000, // Rs 100
      deliveryFeeMinor: 3000, // Rs 30
      freeDeliveryThresholdMinor: 50000, // Rs 500
    };

    const belowMin = calculateOrderPricingForSubtotal(settings, 9999);
    expect(belowMin.meetsMinimumSubtotal).toBe(false);
    expect(belowMin.deliveryFeeMinor).toBe(3000);
    expect(belowMin.taxMinor).toBe(0);
    expect(belowMin.totalMinor).toBe(12999);

    const atMin = calculateOrderPricingForSubtotal(settings, 10000);
    expect(atMin.meetsMinimumSubtotal).toBe(true);
    expect(atMin.qualifiesForFreeDelivery).toBe(false);
    expect(atMin.deliveryFeeMinor).toBe(3000);
    expect(atMin.totalMinor).toBe(13000);

    const justBelowFree = calculateOrderPricingForSubtotal(settings, 49999);
    expect(justBelowFree.qualifiesForFreeDelivery).toBe(false);
    expect(justBelowFree.deliveryFeeMinor).toBe(3000);
    expect(justBelowFree.totalMinor).toBe(52999);

    const atFree = calculateOrderPricingForSubtotal(settings, 50000);
    expect(atFree.qualifiesForFreeDelivery).toBe(true);
    expect(atFree.deliveryFeeMinor).toBe(0);
    expect(atFree.taxMinor).toBe(0);
    expect(atFree.totalMinor).toBe(50000);
  });

  it('validates Stripe provider readiness, supported currencies, and ordering-enabled prerequisites', () => {
    expect(isStripeProviderReady({})).toBe(false);
    expect(isStripeProviderReady({ stripeSecretKey: 'sk_test_123' })).toBe(false);
    expect(
      isStripeProviderReady({ stripeSecretKey: 'sk_test_123', stripeWebhookSecret: 'whsec_123' }),
    ).toBe(true);

    expect(validateSupportedStoreCurrency('INR')).toBe(true);
    expect(validateSupportedStoreCurrency('USD')).toBe(false);

    const errors = collectMergedStoreSettingsValidationErrors({
      location: undefined,
      currency: 'USD',
      timeZone: 'Invalid/Zone',
      businessHours: [],
      isOrderingEnabled: true,
      enabledPaymentMethods: [],
      deliveryRadiusMeters: 5000,
      minimumSubtotalMinor: 10000,
      deliveryFeeMinor: 3000,
      freeDeliveryThresholdMinor: 50000,
      courierPayoutMinor: 4000,
      reservationMinutes: 30,
      offerMinutes: 5,
      staleLocationSeconds: 30,
    });

    const fields = errors.map((e) => e.field);
    expect(fields).toContain('currency');
    expect(fields).toContain('timeZone');
    expect(fields).toContain('location');
    expect(fields).toContain('businessHours');
    expect(fields).toContain('enabledPaymentMethods');
  });

  it('converts client decimal inputs accurately and builds before-save diff rows', () => {
    expect(parseMajorInputToMinor('100')).toBe(10000);
    expect(parseMajorInputToMinor('499.99')).toBe(49999);
    expect(parseMajorInputToMinor('19.5')).toBe(1950);
    expect(parseMajorInputToMinor('-5')).toBeNull();
    expect(parseMajorInputToMinor('10.123')).toBeNull();
    expect(minorToMajorInputString(50000)).toBe('500.00');
    expect(timeStringToMinutes('24:00')).toBe(1440);
    expect(timeStringToMinutes('09:30')).toBe(570);

    const baseline = toStoreSettingsViewDto({
      storeKey: 'default',
      name: 'QuickCart Store',
      deliveryRadiusMeters: 5000,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      businessHours: [],
      isOrderingEnabled: false,
      minimumSubtotalMinor: 10000,
      deliveryFeeMinor: 3000,
      freeDeliveryThresholdMinor: 50000,
      enabledPaymentMethods: [],
      courierPayoutMinor: 4000,
      reservationMinutes: 30,
      offerMinutes: 5,
      staleLocationSeconds: 30,
      version: 0,
      adminGuardVersion: 0,
      updatedBy: null,
      updatedAt: new Date('2026-12-06T00:00:00.000Z'),
    });

    const diffs = computeSettingsDiff(baseline, {
      name: 'QuickCart Jaipur Flagship',
      contactPhone: '+919876543210',
      contactEmail: null,
      location: JAIPUR_STORE_POINT,
      deliveryRadiusMeters: 7500,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      businessHours: [{ day: 1, startMinute: 540, endMinute: 1260 }],
      isOrderingEnabled: true,
      closedReason: null,
      minimumSubtotalMinor: 15000,
      deliveryFeeMinor: 3000,
      freeDeliveryThresholdMinor: 50000,
      enabledPaymentMethods: ['cod'],
      courierPayoutMinor: 4000,
      reservationMinutes: 30,
      offerMinutes: 5,
      staleLocationSeconds: 30,
    });

    const changedFields = diffs.map((d) => d.field);
    expect(changedFields).toEqual([
      'name',
      'contactPhone',
      'location',
      'deliveryRadiusMeters',
      'businessHours',
      'isOrderingEnabled',
      'minimumSubtotalMinor',
      'enabledPaymentMethods',
    ]);
  });
});
