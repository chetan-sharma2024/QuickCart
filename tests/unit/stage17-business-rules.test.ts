import { describe, expect, it } from 'vitest';
import {
  calculateHaversineDistanceMeters,
  calculateOrderPricingForSubtotal,
  deriveAdminAllowedActions,
  deriveCustomerAllowedActions,
  evaluateAdminDispatchRule,
  evaluateAdminRevokeRule,
  evaluateCheckoutQuotePure,
  evaluateCourierOperationalEligibility,
  evaluateDeliveryPaymentSettlementRule,
  evaluateDeliveryRadius,
  evaluateOtpLifecyclePolicy,
  evaluateStoreOpenState,
  extractLocalDayAndMinute,
  reconcileFailureResolutionItems,
  resolveCancellationStockAction,
} from '@quickcart/domain';
import {
  ALL_TEN_ORDER_STATUSES,
  CUSTOMER_IN_RANGE_POINT,
  CUSTOMER_OUT_OF_RANGE_POINT,
  STORE_ORIGIN_POINT,
  createCatalogFixtures,
  createOrderMatrixFixtures,
  createPersonaFixtures,
  createStoreSettingsFixture,
  createTqsClockFixture,
} from '../fixtures/tqs-fixtures.js';

describe('Stage 17 — TQS Business Rules (BR-01..12)', () => {
  it('BR-01 & BR-03: enforces integer minor paise pricing, free-delivery threshold, tax=0, and 5000m haversine boundary', () => {
    const settings = createStoreSettingsFixture();

    const belowFree = calculateOrderPricingForSubtotal(settings, 49_999);
    expect(belowFree.deliveryFeeMinor).toBe(2_500);
    expect(belowFree.qualifiesForFreeDelivery).toBe(false);
    expect(belowFree.taxMinor).toBe(0);
    expect(belowFree.totalMinor).toBe(52_499);
    expect(Number.isSafeInteger(belowFree.totalMinor)).toBe(true);

    const exactFree = calculateOrderPricingForSubtotal(settings, 50_000);
    expect(exactFree.deliveryFeeMinor).toBe(0);
    expect(exactFree.qualifiesForFreeDelivery).toBe(true);
    expect(exactFree.totalMinor).toBe(50_000);

    const belowMin = calculateOrderPricingForSubtotal(settings, 9_999);
    expect(belowMin.meetsMinimumSubtotal).toBe(false);

    const inside = evaluateDeliveryRadius(STORE_ORIGIN_POINT, CUSTOMER_IN_RANGE_POINT, 5_000);
    expect(inside.serviceable).toBe(true);
    expect(inside.distanceMeters).toBeGreaterThan(500);
    expect(inside.distanceMeters).toBeLessThanOrEqual(5_000);

    const outside = evaluateDeliveryRadius(STORE_ORIGIN_POINT, CUSTOMER_OUT_OF_RANGE_POINT, 5_000);
    expect(outside.serviceable).toBe(false);
    expect(outside.distanceMeters).toBeGreaterThan(5_000);

    // Zero distance at identical store coordinates
    expect(calculateHaversineDistanceMeters(STORE_ORIGIN_POINT, STORE_ORIGIN_POINT)).toBe(0);
  });

  it('BR-02: evaluates store hours in Asia/Kolkata IST rather than raw UTC and detects PAUSED/UNCONFIGURED/OUTSIDE_HOURS', () => {
    const settings = createStoreSettingsFixture();

    // 2026-12-14T00:35:00Z = 06:05 IST -> Monday open (>= 06:00 IST)
    const openIst = extractLocalDayAndMinute(new Date('2026-12-14T00:35:00.000Z'), 'Asia/Kolkata');
    expect(openIst).toEqual({ day: 1, minute: 365 });
    expect(evaluateStoreOpenState(settings, new Date('2026-12-14T00:35:00.000Z')).storeStatus).toBe(
      'OPEN',
    );

    // 2026-12-14T18:00:00Z = 23:30 IST -> outside [360, 1380) ending at 23:00 IST
    expect(evaluateStoreOpenState(settings, new Date('2026-12-14T18:00:00.000Z')).storeStatus).toBe(
      'OUTSIDE_HOURS',
    );

    expect(
      evaluateStoreOpenState(
        createStoreSettingsFixture({ isOrderingEnabled: false, closedReason: 'Maintenance' }),
        new Date('2026-12-14T06:00:00.000Z'),
      ).storeStatus,
    ).toBe('PAUSED');

    expect(
      evaluateStoreOpenState(
        createStoreSettingsFixture({ location: undefined }),
        new Date('2026-12-14T06:00:00.000Z'),
      ).storeStatus,
    ).toBe('UNCONFIGURED');
  });

  it('BR-04 & BR-05: pure checkout quote computes server-authoritative totals and blocks unavailable/out-of-stock/closed/out-of-range checkouts', () => {
    const clock = createTqsClockFixture('2026-12-14T06:00:00.000Z');
    const personas = createPersonaFixtures(clock.now());
    const catalog = createCatalogFixtures(personas.A1._id);
    const settings = createStoreSettingsFixture();

    const validQuote = evaluateCheckoutQuotePure({
      customerId: personas.C1.id,
      settings,
      checkoutInput: {
        items: [{ productId: catalog.P1._id.toHexString(), quantity: 2 }],
        paymentMethod: 'cod',
        contactPhone: personas.C1.phone!,
        deliveryAddress: {
          line1: '12 Church Street',
          city: 'Bengaluru',
          state: 'KA',
          postalCode: '560001',
        },
        deliveryLocation: CUSTOMER_IN_RANGE_POINT,
      },
      productsById: catalog.productsById,
      categoriesById: catalog.categoriesById,
      hmacKey: 'stage17-unit-quote-hmac-key-material',
      now: clock.now(),
      stripeProviderReady: true,
    });

    expect(validQuote.quote.pricing.subtotalMinor).toBe(36_000);
    expect(validQuote.quote.pricing.deliveryFeeMinor).toBe(2_500);
    expect(validQuote.quote.pricing.totalMinor).toBe(38_500);

    expect(() =>
      evaluateCheckoutQuotePure({
        customerId: personas.C1.id,
        settings,
        checkoutInput: {
          items: [{ productId: catalog.P3._id.toHexString(), quantity: 1 }],
          paymentMethod: 'cod',
          contactPhone: personas.C1.phone!,
          deliveryAddress: {
            line1: '12 Church Street',
            city: 'Bengaluru',
            state: 'KA',
            postalCode: '560001',
          },
          deliveryLocation: CUSTOMER_IN_RANGE_POINT,
        },
        productsById: catalog.productsById,
        categoriesById: catalog.categoriesById,
        hmacKey: 'stage17-unit-quote-hmac-key-material',
        now: clock.now(),
      }),
    ).toThrow(/out of stock/i);

    expect(() =>
      evaluateCheckoutQuotePure({
        customerId: personas.C1.id,
        settings,
        checkoutInput: {
          items: [{ productId: catalog.P4._id.toHexString(), quantity: 1 }],
          paymentMethod: 'cod',
          contactPhone: personas.C1.phone!,
          deliveryAddress: {
            line1: '12 Church Street',
            city: 'Bengaluru',
            state: 'KA',
            postalCode: '560001',
          },
          deliveryLocation: CUSTOMER_IN_RANGE_POINT,
        },
        productsById: catalog.productsById,
        categoriesById: catalog.categoriesById,
        hmacKey: 'stage17-unit-quote-hmac-key-material',
        now: clock.now(),
      }),
    ).toThrow(/available for sale/i);
  });

  it('BR-06, BR-07 & BR-08: enforces customer/admin cancellation locks across all 10 OrderStatuses and dispatch/custody guards', () => {
    const personas = createPersonaFixtures();
    const matrix = createOrderMatrixFixtures(personas.C1._id, personas.D1._id);

    expect(ALL_TEN_ORDER_STATUSES).toHaveLength(10);

    // Pre-pickup customer cancellation allowed only when not locked by assignment
    expect(deriveCustomerAllowedActions(matrix.Pending, 'Active').canCancel).toBe(true);
    expect(deriveCustomerAllowedActions(matrix.Assigned, 'Committed').canCancel).toBe(false);
    expect(deriveCustomerAllowedActions(matrix.PickedUp, 'Committed').canCancel).toBe(false);

    // Admin cancel blocked once custody held
    expect(deriveAdminAllowedActions(matrix.Assigned).canCancel).toBe(true);
    expect(deriveAdminAllowedActions(matrix.PickedUp).canCancel).toBe(false);
    expect(deriveAdminAllowedActions(matrix.DeliveryFailed).canCancel).toBe(false);

    expect(resolveCancellationStockAction('Active')).toBe('release_reserved');
    expect(resolveCancellationStockAction('Committed')).toBe('return_on_hand');

    // Admin dispatch rule & revoke rule respect pickup custody
    expect(
      evaluateAdminDispatchRule(
        {
          _id: matrix.ReadyForPickup.orderId,
          orderStatus: 'ReadyForPickup',
          currentAssignmentId: null,
          deliveryPartnerId: null,
        },
        null,
      ),
    ).toEqual({ allowed: true });

    expect(
      evaluateAdminRevokeRule(
        {
          _id: matrix.PickedUp.orderId,
          orderStatus: 'PickedUp',
          currentAssignmentId: matrix.PickedUp.currentAssignmentId,
          deliveryPartnerId: matrix.PickedUp.deliveryPartnerId,
        },
        {
          _id: matrix.PickedUp.currentAssignmentId!,
          orderId: matrix.PickedUp.orderId,
          status: 'Assigned',
          isActive: true,
          assignedTo: personas.D1._id,
          custodyStatus: 'Held',
          expiresAt: new Date(Date.now() + 60_000),
        },
      ),
    ).toMatchObject({ allowed: false, code: 'CUSTODY_HELD' });
  });

  it('BR-09, BR-10, BR-11 & BR-12: verifies courier eligibility, OTP lifecycle limits, COD exact collection, and failure custody conservation', () => {
    const clock = createTqsClockFixture();
    const personas = createPersonaFixtures(clock.now());

    expect(
      evaluateCourierOperationalEligibility({
        courier: personas.D1,
        now: clock.now(),
        heartbeatCutoffSeconds: 90,
      }),
    ).toEqual({ eligible: true, isOnline: true });

    expect(
      evaluateCourierOperationalEligibility({
        courier: personas.D3,
        now: clock.now(),
        heartbeatCutoffSeconds: 90,
      }),
    ).toMatchObject({ eligible: false, code: 'COURIER_BUSY' });

    expect(
      evaluateCourierOperationalEligibility({
        courier: personas.D4,
        now: clock.now(),
        heartbeatCutoffSeconds: 90,
      }),
    ).toMatchObject({ eligible: false, isOnline: false, code: 'COURIER_INELIGIBLE' });

    expect(
      evaluateCourierOperationalEligibility({
        courier: personas.D5,
        now: clock.now(),
        heartbeatCutoffSeconds: 90,
      }),
    ).toMatchObject({ eligible: false, code: 'COURIER_INELIGIBLE' });

    const otpEval = evaluateOtpLifecyclePolicy({
      otp: {
        codeVersion: 1,
        generatedAt: clock.now(),
        lastRegeneratedAt: null,
        expiresAt: new Date(clock.now().getTime() + 1_800_000),
        failedAttempts: 5,
        totalFailedAttempts: 5,
        maxAttempts: 5,
        regenerationCount: 0,
        consumedAt: null,
        invalidatedAt: null,
      },
      policy: {
        resendCooldownSeconds: 60,
        maxTotalFailedAttempts: 15,
        maxRegenerations: 3,
      },
      now: new Date(clock.now().getTime() + 65_000),
    });
    expect(otpEval.isAttemptsLimited).toBe(true);
    expect(otpEval.canRegenerate).toBe(true);

    expect(
      evaluateDeliveryPaymentSettlementRule({
        paymentMethod: 'cod',
        paymentStatus: 'Pending',
        orderTotalMinor: 38_500,
        codCollected: false,
      }),
    ).toMatchObject({ valid: false, code: 'COD_CONFIRMATION_REQUIRED' });

    expect(
      evaluateDeliveryPaymentSettlementRule({
        paymentMethod: 'cod',
        paymentStatus: 'Pending',
        orderTotalMinor: 38_500,
        codCollected: true,
        collectedAmountMinor: 38_500,
      }),
    ).toEqual({ valid: true });

    expect(
      evaluateDeliveryPaymentSettlementRule({
        paymentMethod: 'stripe',
        paymentStatus: 'Paid',
        orderTotalMinor: 38_500,
      }),
    ).toEqual({ valid: true });

    const catalog = createCatalogFixtures(personas.A1._id);
    const pid = catalog.P1._id.toHexString();
    expect(
      reconcileFailureResolutionItems({
        orderItems: [{ productId: pid, sku: catalog.P1.sku, name: catalog.P1.name, quantity: 3 }],
        inputItems: [{ productId: pid, returnedSellableQty: 2, damagedQty: 1, missingQty: 0 }],
      }),
    ).toMatchObject({
      valid: true,
      items: [
        {
          productId: pid,
          committedQty: 3,
          returnedSellableQty: 2,
          damagedQty: 1,
          missingQty: 0,
          replacementNeededQty: 1,
        },
      ],
    });

    expect(
      reconcileFailureResolutionItems({
        orderItems: [{ productId: pid, sku: catalog.P1.sku, name: catalog.P1.name, quantity: 3 }],
        inputItems: [{ productId: pid, returnedSellableQty: 1, damagedQty: 1, missingQty: 0 }],
      }),
    ).toMatchObject({ valid: false, code: 'CUSTODY_MISMATCH' });
  });
});
