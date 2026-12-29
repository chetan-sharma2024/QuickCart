import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  AdminOrderDetailBundleDtoSchema,
  AdminOrderSummaryDtoSchema,
  AdminOrdersQuerySchema,
  OrderCommandResultDtoSchema,
  computeOrderCommandPayloadHash,
} from '@quickcart/contracts';
import {
  deriveAdminAllowedActions,
  deriveCustomerAllowedActions,
  evaluateAdminCancelRule,
  evaluateConfirmCodOrderRule,
  evaluateCustomerCancelRule,
  evaluatePrepareOrderRule,
  evaluateReadyOrderRule,
  isPaymentClearedForPreparation,
  resolveCancellationStockAction,
  toAdminOrderDetailBundleDto,
  toAdminOrderSummaryDto,
  toOrderCommandResultDto,
} from '@quickcart/domain';
import {
  getStage09IndexManifest,
  type InventoryReservationRecord,
  type OrderRecord,
  type OrderStatusHistoryRecord,
  type PaymentAttemptRecord,
  type RefundRecord,
} from '@quickcart/persistence';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

function makeOrderRecord(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const now = new Date('2026-12-09T08:00:00.000Z');
  return {
    _id: makeObjectId(500),
    orderNumber: 'QC-20261209-STAGE9',
    customerId: makeObjectId(100),
    customerName: 'Aarav Rao',
    contactPhone: '+919876543210',
    deliveryAddress: {
      line1: '18 Residency Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560025',
    },
    deliveryLocation: { type: 'Point', coordinates: [77.601, 12.971] },
    serviceability: {
      distanceMeters: 1100,
      radiusMeters: 5000,
    },
    idempotencyKey: 'secret-checkout-key-0001',
    payloadHash: 'secret-payload-hash',
    quoteFingerprint: 'secret-quote-fp',
    settingsVersion: 2,
    currency: 'INR',
    timeZone: 'Asia/Kolkata',
    orderStatus: 'Pending',
    paymentMethod: 'cod',
    paymentStatus: 'Pending',
    items: [
      {
        productId: makeObjectId(1),
        sku: 'MILK-1L',
        name: 'Farm Fresh Milk 1L',
        unit: '1 L',
        imagePublicId: 'quickcart/milk',
        imageUrl: 'https://res.cloudinary.com/quickcart/image/upload/v1/milk.png',
        unitPriceMinor: 6500,
        quantity: 2,
        lineTotalMinor: 13000,
      },
    ],
    pricing: {
      subtotalMinor: 13000,
      deliveryFeeMinor: 3000,
      taxMinor: 0,
      totalMinor: 16000,
      minimumSubtotalMinor: 10000,
      freeDeliveryThresholdMinor: 50000,
      qualifiesForFreeDelivery: false,
      taxPolicyVersion: null,
    },
    reservationId: makeObjectId(600),
    reservationExpiresAt: new Date(now.getTime() + 15 * 60_000),
    paymentAttemptId: makeObjectId(700),
    primaryPaymentAttemptId: null,
    currentAssignmentId: null,
    deliveryPartnerId: null,
    courierPayoutMinor: 4000,
    cancellationReason: null,
    cancelledBy: null,
    placedAt: now,
    confirmedAt: null,
    preparingAt: null,
    readyForPickupAt: null,
    assignedAt: null,
    pickedUpAt: null,
    outForDeliveryAt: null,
    deliveredAt: null,
    cancelledAt: null,
    version: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Stage 09 Order Operations pure rules, DTO security, and migrations', () => {
  it('enforces COD vs Stripe payment gate before preparation', () => {
    expect(
      isPaymentClearedForPreparation({
        paymentMethod: 'cod',
        paymentStatus: 'Pending',
        primaryPaymentAttemptId: null,
      }),
    ).toBe(true);

    expect(
      isPaymentClearedForPreparation({
        paymentMethod: 'stripe',
        paymentStatus: 'Pending',
        primaryPaymentAttemptId: null,
      }),
    ).toBe(false);

    expect(
      isPaymentClearedForPreparation({
        paymentMethod: 'stripe',
        paymentStatus: 'Paid',
        primaryPaymentAttemptId: makeObjectId(701),
      }),
    ).toBe(true);
  });

  it('evaluates COD confirm, prepare, ready, customer cancel, and admin custody rules accurately', () => {
    const now = new Date('2026-12-09T08:05:00.000Z');
    const codPending = makeOrderRecord({ orderStatus: 'Pending', paymentMethod: 'cod' });
    expect(
      evaluateConfirmCodOrderRule({
        order: codPending,
        reservationStatus: 'Active',
        reservationExpiresAt: new Date(now.getTime() + 5 * 60_000),
        now,
      }),
    ).toEqual({ allowed: true });

    expect(
      evaluateConfirmCodOrderRule({
        order: codPending,
        reservationStatus: 'Active',
        reservationExpiresAt: new Date(now.getTime() - 1),
        now,
      }),
    ).toMatchObject({ allowed: false, code: 'RESERVATION_EXPIRED' });

    expect(
      evaluateConfirmCodOrderRule({
        order: makeOrderRecord({ paymentMethod: 'stripe', orderStatus: 'Pending' }),
        reservationStatus: 'Active',
        reservationExpiresAt: new Date(now.getTime() + 5 * 60_000),
        now,
      }),
    ).toMatchObject({ allowed: false, code: 'INVALID_TRANSITION' });

    expect(
      evaluatePrepareOrderRule(makeOrderRecord({ orderStatus: 'Confirmed', paymentMethod: 'cod' })),
    ).toEqual({ allowed: true });

    expect(
      evaluatePrepareOrderRule(
        makeOrderRecord({
          orderStatus: 'Confirmed',
          paymentMethod: 'stripe',
          paymentStatus: 'Pending',
          primaryPaymentAttemptId: null,
        }),
      ),
    ).toMatchObject({ allowed: false, code: 'INVALID_TRANSITION' });

    expect(evaluateReadyOrderRule(makeOrderRecord({ orderStatus: 'Preparing' }))).toEqual({
      allowed: true,
    });
    expect(evaluateReadyOrderRule(makeOrderRecord({ orderStatus: 'Confirmed' }))).toMatchObject({
      allowed: false,
      code: 'INVALID_TRANSITION',
    });

    expect(evaluateCustomerCancelRule(makeOrderRecord({ orderStatus: 'ReadyForPickup' }))).toEqual({
      allowed: true,
    });
    expect(
      evaluateCustomerCancelRule(
        makeOrderRecord({ orderStatus: 'ReadyForPickup', deliveryPartnerId: makeObjectId(99) }),
      ),
    ).toMatchObject({ allowed: false, code: 'CANCELLATION_NOT_ALLOWED' });
    expect(evaluateCustomerCancelRule(makeOrderRecord({ orderStatus: 'Assigned' }))).toMatchObject({
      allowed: false,
      code: 'CANCELLATION_NOT_ALLOWED',
    });

    expect(evaluateAdminCancelRule(makeOrderRecord({ orderStatus: 'Assigned' }))).toEqual({
      allowed: true,
    });
    expect(evaluateAdminCancelRule(makeOrderRecord({ orderStatus: 'PickedUp' }))).toMatchObject({
      allowed: false,
      code: 'CUSTODY_HELD',
    });
    expect(
      evaluateAdminCancelRule(makeOrderRecord({ orderStatus: 'OutForDelivery' })),
    ).toMatchObject({ allowed: false, code: 'CUSTODY_HELD' });
    expect(evaluateAdminCancelRule(makeOrderRecord({ orderStatus: 'Cancelled' }))).toMatchObject({
      allowed: false,
      code: 'INVALID_TRANSITION',
    });
  });

  it('derives customer and admin allowedActions and cancellation stock action deterministically', () => {
    expect(resolveCancellationStockAction('Active')).toBe('release_reserved');
    expect(resolveCancellationStockAction('Committed')).toBe('return_on_hand');
    expect(resolveCancellationStockAction('Released')).toBe('noop');
    expect(resolveCancellationStockAction('Expired')).toBe('noop');

    expect(
      deriveCustomerAllowedActions(
        makeOrderRecord({ orderStatus: 'Preparing', paymentMethod: 'cod' }),
        'Committed',
      ),
    ).toEqual({
      canCancel: true,
      canPayOnline: false,
      canTrack: false,
      canChat: false,
    });

    expect(
      deriveCustomerAllowedActions(
        makeOrderRecord({
          orderStatus: 'ReadyForPickup',
          currentAssignmentId: makeObjectId(901),
        }),
        'Committed',
      ).canCancel,
    ).toBe(false);

    expect(
      deriveAdminAllowedActions(
        makeOrderRecord({ orderStatus: 'Pending', paymentMethod: 'cod', paymentStatus: 'Pending' }),
      ),
    ).toEqual({
      canConfirm: true,
      canPrepare: false,
      canReady: false,
      canCancel: true,
    });

    expect(
      deriveAdminAllowedActions(
        makeOrderRecord({
          orderStatus: 'PickedUp',
          paymentMethod: 'cod',
          paymentStatus: 'Pending',
        }),
      ),
    ).toEqual({
      canConfirm: false,
      canPrepare: false,
      canReady: false,
      canCancel: false,
    });
  });

  it('strips sensitive checkoutUrl and internal fields from admin order summary and detail bundle DTOs', async () => {
    const now = new Date('2026-12-09T08:00:00.000Z');
    const order = makeOrderRecord({
      paymentMethod: 'stripe',
      orderStatus: 'Confirmed',
      paymentStatus: 'Paid',
      primaryPaymentAttemptId: makeObjectId(700),
      confirmedAt: now,
      version: 1,
    });
    const reservation: InventoryReservationRecord = {
      _id: order.reservationId,
      orderId: order._id,
      customerId: order.customerId,
      status: 'Committed',
      items: [{ productId: makeObjectId(1), quantity: 2 }],
      reservationMinutes: 15,
      expiresAt: order.reservationExpiresAt,
      releasedAt: null,
      committedAt: now,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    const paymentAttempt: PaymentAttemptRecord = {
      _id: makeObjectId(700),
      orderId: order._id,
      customerId: order.customerId,
      attemptNumber: 1,
      isPrimary: true,
      provider: 'stripe',
      method: 'stripe',
      status: 'Paid',
      amountMinor: 16000,
      settledAmountMinor: 16000,
      currency: 'INR',
      idempotencyKey: 'secret-idem',
      providerIdempotencyKey: 'secret-provider-idem',
      stripeSessionId: 'cs_test_123',
      stripePaymentIntentId: 'pi_test_123',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_secret_url',
      expiresAt: order.reservationExpiresAt,
      sessionExpiresAt: order.reservationExpiresAt,
      settledAt: now,
      paidAt: now,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    const refund: RefundRecord = {
      _id: makeObjectId(800),
      orderId: order._id,
      paymentAttemptId: paymentAttempt._id,
      customerId: order.customerId,
      provider: 'stripe',
      reasonType: 'ExcessPayment',
      reason: 'Duplicate attempt settled',
      amountMinor: 16000,
      currency: 'INR',
      status: 'Refunded',
      providerOperationVersion: 1,
      providerIdempotencyKey: 'refund-idem',
      stripeRefundId: 're_test_123',
      priorProviderOperations: [],
      failureCode: null,
      failureReason: null,
      refundedAt: now,
      failedAt: null,
      initiatedBy: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    const timeline: OrderStatusHistoryRecord[] = [
      {
        _id: makeObjectId(900),
        orderId: order._id,
        fromStatus: null,
        toStatus: 'Pending',
        actorType: 'User',
        actorId: order.customerId,
        reason: 'Placed',
        operationKey: 'op-0',
        occurredAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ];

    const summary = AdminOrderSummaryDtoSchema.parse(
      toAdminOrderSummaryDto(order, { customerEmail: 'aarav@example.com' }),
    );
    expect(summary.customerEmail).toBe('aarav@example.com');
    expect(summary.allowedActions.canPrepare).toBe(true);

    const bundle = AdminOrderDetailBundleDtoSchema.parse(
      toAdminOrderDetailBundleDto({
        order,
        reservation,
        paymentAttempt,
        payments: [paymentAttempt],
        refunds: [refund],
        timeline,
        now,
      }),
    );

    expect(bundle.assignments).toEqual([]);
    expect(bundle.order.payment.checkoutUrl).toBeNull();
    expect(bundle.payments[0]?.checkoutUrl).toBeNull();
    expect((bundle.order as unknown as Record<string, unknown>)['idempotencyKey']).toBeUndefined();

    const cmdResult = OrderCommandResultDtoSchema.parse(
      toOrderCommandResultDto({
        order,
        refund,
      }),
    );
    expect(cmdResult.refund?.id).toBe(refund._id.toHexString());

    const h1 = await computeOrderCommandPayloadHash('admin.cancel', summary.id, {
      expectedVersion: 1,
      reason: 'Customer requested cancel',
    });
    const h2 = await computeOrderCommandPayloadHash('admin.cancel', summary.id, {
      expectedVersion: 1,
      reason: 'Different reason',
    });
    expect(h1).not.toBe(h2);

    expect(AdminOrdersQuerySchema.safeParse({ limit: '10', q: 'QC-123' }).success).toBe(true);
    expect(getStage09IndexManifest().map((idx) => idx.name)).toEqual([
      'orders_created_id_idx',
      'orders_paymentStatus_created_idx',
      'orders_deliveryPartner_status_created_idx',
    ]);
  });
});
