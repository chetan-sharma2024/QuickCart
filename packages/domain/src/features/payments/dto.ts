import {
  PaymentViewDtoSchema,
  RefundViewDtoSchema,
  serializeNullableUtcDate,
  serializeObjectId,
  serializeUtcDate,
  type PaymentViewDto,
  type RefundViewDto,
} from '@quickcart/contracts';
import type { PaymentAttemptRecord, RefundRecord } from '@quickcart/persistence';

export interface PaymentViewDtoOptions {
  /**
   * Customer order-payment projections set `includeCheckoutUrl: true` (gated to open,
   * unexpired Stripe attempts). Admin endpoints MUST pass `includeCheckoutUrl: false`.
   */
  includeCheckoutUrl: boolean;
  orderNumber?: string;
  orderReservationExpiresAt?: Date;
  now?: Date;
}

export function toPaymentViewDto(
  attempt: PaymentAttemptRecord,
  options: PaymentViewDtoOptions,
): PaymentViewDto {
  const nowMs = (options.now ?? new Date()).getTime();
  const reservationAlive =
    !options.orderReservationExpiresAt || options.orderReservationExpiresAt.getTime() >= nowMs;
  const isOpenStripe =
    attempt.method === 'stripe' &&
    (attempt.status === 'Pending' || attempt.status === 'Processing') &&
    reservationAlive;

  const checkoutUrl =
    options.includeCheckoutUrl && isOpenStripe ? (attempt.checkoutUrl ?? null) : null;

  return PaymentViewDtoSchema.parse({
    id: serializeObjectId(attempt._id),
    orderId: serializeObjectId(attempt.orderId),
    ...(options.orderNumber ? { orderNumber: options.orderNumber } : {}),
    customerId: serializeObjectId(attempt.customerId),
    attemptNumber: attempt.attemptNumber ?? 1,
    isPrimary: Boolean(attempt.isPrimary),
    provider: attempt.provider,
    method: attempt.method,
    status: attempt.status,
    amountMinor: attempt.amountMinor,
    settledAmountMinor: attempt.settledAmountMinor ?? null,
    currency: attempt.currency,
    checkoutUrl,
    providerSessionId: attempt.stripeSessionId ?? null,
    providerPaymentIntentId: attempt.stripePaymentIntentId ?? null,
    providerChargeId: attempt.stripeChargeId ?? null,
    failureCode: attempt.failureCode ?? null,
    failureReason: attempt.failureReason ?? null,
    sessionExpiresAt: serializeNullableUtcDate(attempt.sessionExpiresAt ?? attempt.expiresAt),
    paidAt: serializeNullableUtcDate(attempt.paidAt ?? attempt.settledAt),
    failedAt: serializeNullableUtcDate(attempt.failedAt ?? null),
    expiredAt: serializeNullableUtcDate(attempt.expiredAt ?? null),
    supersededAt: serializeNullableUtcDate(attempt.supersededAt ?? null),
    collectionConfirmedAt: serializeNullableUtcDate(attempt.collectionConfirmedAt ?? null),
    version: attempt.version,
    createdAt: serializeUtcDate(attempt.createdAt),
    updatedAt: serializeUtcDate(attempt.updatedAt),
  });
}

export function toRefundViewDto(
  refund: RefundRecord,
  options: { orderNumber?: string } = {},
): RefundViewDto {
  return RefundViewDtoSchema.parse({
    id: serializeObjectId(refund._id),
    orderId: serializeObjectId(refund.orderId),
    ...(options.orderNumber ? { orderNumber: options.orderNumber } : {}),
    paymentAttemptId: serializeObjectId(refund.paymentAttemptId),
    customerId: serializeObjectId(refund.customerId),
    provider: refund.provider,
    reasonType: refund.reasonType,
    reason: refund.reason ?? null,
    status: refund.status,
    amountMinor: refund.amountMinor,
    currency: refund.currency,
    providerRefundId: refund.stripeRefundId ?? null,
    providerOperationVersion: refund.providerOperationVersion,
    priorProviderOperations: refund.priorProviderOperations.slice(-25).map((entry) => ({
      providerOperationVersion: entry.providerOperationVersion,
      providerRefundId: entry.stripeRefundId ?? null,
      failureCode: entry.failureCode ?? null,
      failureReason: entry.failureReason ?? null,
      failedAt: serializeUtcDate(entry.failedAt),
      initiatedBy: entry.initiatedBy ? serializeObjectId(entry.initiatedBy) : null,
    })),
    failureCode: refund.failureCode ?? null,
    failureReason: refund.failureReason ?? null,
    refundedAt: serializeNullableUtcDate(refund.refundedAt),
    failedAt: serializeNullableUtcDate(refund.failedAt),
    initiatedBy: refund.initiatedBy ? serializeObjectId(refund.initiatedBy) : null,
    version: refund.version,
    createdAt: serializeUtcDate(refund.createdAt),
    updatedAt: serializeUtcDate(refund.updatedAt),
  });
}
