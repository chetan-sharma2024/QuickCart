import { z } from 'zod';
import { HttpsUrlSchema } from './catalog.js';
import { OrderSummaryDtoSchema } from './checkout.js';
import { computePayloadHash } from './concurrency.js';
import {
  AttemptStatusSchema,
  OrderStatusSchema,
  PaymentMethodSchema,
  PaymentStatusSchema,
  RefundReasonTypeSchema,
  RefundStatusSchema,
} from './enums.js';
import { CurrencyCodeSchema } from './persistence.js';
import {
  IsoCalendarDateSchema,
  IsoDateSchema,
  ObjectIdSchema,
  PositiveMinorUnitsSchema,
  VersionSchema,
  hasForbiddenOperatorKey,
  trimmedStringSchema,
} from './primitives.js';

export const STAGE_08_ERROR_CODES = [
  'PROVIDER_NOT_READY',
  'PROVIDER_UNAVAILABLE',
  'INVALID_SIGNATURE',
  'INBOX_UNAVAILABLE',
  'PAYMENT_RETRY_NOT_ALLOWED',
  'PAYMENT_NOT_STRIPE',
  'RESERVATION_EXPIRED',
  'PAYMENT_NOT_RECONCILABLE',
  'REFUND_NOT_RETRYABLE',
  'AMOUNT_MISMATCH',
] as const;
export type Stage08ErrorCode = (typeof STAGE_08_ERROR_CODES)[number];

export const PriorRefundOperationViewSchema = z.strictObject({
  providerOperationVersion: z.number().int().min(1),
  providerRefundId: trimmedStringSchema(1, 160, 'Provider refund ID').nullable(),
  failureCode: trimmedStringSchema(1, 64, 'Failure code').nullable(),
  failureReason: trimmedStringSchema(1, 300, 'Failure reason').nullable(),
  failedAt: IsoDateSchema,
  initiatedBy: ObjectIdSchema.nullable(),
});
export type PriorRefundOperationViewDto = z.infer<typeof PriorRefundOperationViewSchema>;

export const PaymentViewDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  orderId: ObjectIdSchema,
  orderNumber: trimmedStringSchema(4, 32, 'Order number').optional(),
  customerId: ObjectIdSchema,
  attemptNumber: z.number().int().min(1),
  isPrimary: z.boolean(),
  provider: PaymentMethodSchema,
  method: PaymentMethodSchema,
  status: AttemptStatusSchema,
  amountMinor: PositiveMinorUnitsSchema,
  settledAmountMinor: PositiveMinorUnitsSchema.nullable(),
  currency: CurrencyCodeSchema,
  checkoutUrl: HttpsUrlSchema.nullable(),
  providerSessionId: trimmedStringSchema(1, 160, 'Provider session ID').nullable(),
  providerPaymentIntentId: trimmedStringSchema(1, 160, 'Provider payment intent ID').nullable(),
  providerChargeId: trimmedStringSchema(1, 160, 'Provider charge ID').nullable(),
  failureCode: trimmedStringSchema(1, 64, 'Failure code').nullable(),
  failureReason: trimmedStringSchema(1, 300, 'Failure reason').nullable(),
  sessionExpiresAt: IsoDateSchema.nullable(),
  paidAt: IsoDateSchema.nullable(),
  failedAt: IsoDateSchema.nullable(),
  expiredAt: IsoDateSchema.nullable(),
  supersededAt: IsoDateSchema.nullable(),
  collectionConfirmedAt: IsoDateSchema.nullable(),
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type PaymentViewDto = z.infer<typeof PaymentViewDtoSchema>;

export const RefundViewDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  orderId: ObjectIdSchema,
  orderNumber: trimmedStringSchema(4, 32, 'Order number').optional(),
  paymentAttemptId: ObjectIdSchema,
  customerId: ObjectIdSchema,
  provider: z.literal('stripe'),
  reasonType: RefundReasonTypeSchema,
  reason: trimmedStringSchema(1, 500, 'Refund reason').nullable(),
  status: RefundStatusSchema,
  amountMinor: PositiveMinorUnitsSchema,
  currency: CurrencyCodeSchema,
  providerRefundId: trimmedStringSchema(1, 160, 'Provider refund ID').nullable(),
  providerOperationVersion: z.number().int().min(1),
  priorProviderOperations: z.array(PriorRefundOperationViewSchema).max(25),
  failureCode: trimmedStringSchema(1, 64, 'Failure code').nullable(),
  failureReason: trimmedStringSchema(1, 300, 'Failure reason').nullable(),
  refundedAt: IsoDateSchema.nullable(),
  failedAt: IsoDateSchema.nullable(),
  initiatedBy: ObjectIdSchema.nullable(),
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type RefundViewDto = z.infer<typeof RefundViewDtoSchema>;

/**
 * API-038 GET /api/orders/:id/payment
 */
export const OrderPaymentStateDtoSchema = z.strictObject({
  orderId: ObjectIdSchema,
  orderNumber: trimmedStringSchema(4, 32, 'Order number'),
  orderStatus: OrderStatusSchema,
  paymentMethod: PaymentMethodSchema,
  paymentStatus: PaymentStatusSchema,
  currency: CurrencyCodeSchema,
  amountMinor: PositiveMinorUnitsSchema,
  primaryAttemptId: ObjectIdSchema.nullable(),
  attempts: z.array(PaymentViewDtoSchema),
  refunds: z.array(RefundViewDtoSchema),
  canRetry: z.boolean(),
  checkoutUrl: HttpsUrlSchema.nullable(),
  reservationExpiresAt: IsoDateSchema,
  orderVersion: VersionSchema,
});
export type OrderPaymentStateDto = z.infer<typeof OrderPaymentStateDtoSchema>;

/**
 * API-039 POST /api/orders/:id/retry-payment (202 Accepted)
 */
export const RetryOrderPaymentInputSchema = z
  .strictObject({
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type RetryOrderPaymentInput = z.infer<typeof RetryOrderPaymentInputSchema>;

export const RetryOrderPaymentResultDtoSchema = z.strictObject({
  order: OrderSummaryDtoSchema,
  payment: PaymentViewDtoSchema,
  checkoutUrl: HttpsUrlSchema.nullable().optional(),
});
export type RetryOrderPaymentResultDto = z.infer<typeof RetryOrderPaymentResultDtoSchema>;

/**
 * API-040 POST /api/webhooks/stripe (transport exception — native `{ received: true }`)
 */
export const StripeWebhookAckDtoSchema = z.strictObject({
  received: z.literal(true),
});
export type StripeWebhookAckDto = z.infer<typeof StripeWebhookAckDtoSchema>;

/**
 * API-070 GET /api/admin/payments
 */
export const AdminPaymentsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  orderId: ObjectIdSchema.optional(),
  status: AttemptStatusSchema.optional(),
  method: PaymentMethodSchema.optional(),
  from: IsoCalendarDateSchema.optional(),
  to: IsoCalendarDateSchema.optional(),
});
export type AdminPaymentsQuery = z.infer<typeof AdminPaymentsQuerySchema>;

/**
 * API-071 GET /api/admin/refunds
 */
export const AdminRefundsQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  orderId: ObjectIdSchema.optional(),
  status: RefundStatusSchema.optional(),
  reasonType: RefundReasonTypeSchema.optional(),
  from: IsoCalendarDateSchema.optional(),
  to: IsoCalendarDateSchema.optional(),
});
export type AdminRefundsQuery = z.infer<typeof AdminRefundsQuerySchema>;

/**
 * API-072 POST /api/admin/refunds/:id/retry (202 Accepted)
 */
export const AdminRefundRetryInputSchema = z
  .strictObject({
    reason: trimmedStringSchema(3, 300, 'Retry reason'),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type AdminRefundRetryInput = z.infer<typeof AdminRefundRetryInputSchema>;

export const AdminRefundRetryResultDtoSchema = z.strictObject({
  refund: RefundViewDtoSchema,
  jobId: ObjectIdSchema,
});
export type AdminRefundRetryResultDto = z.infer<typeof AdminRefundRetryResultDtoSchema>;

/**
 * API-073 POST /api/admin/payments/:id/reconcile (202 Accepted)
 */
export const AdminPaymentReconcileInputSchema = z
  .strictObject({
    reason: trimmedStringSchema(3, 300, 'Reconciliation reason'),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type AdminPaymentReconcileInput = z.infer<typeof AdminPaymentReconcileInputSchema>;

export const AdminPaymentReconcileResultDtoSchema = z.strictObject({
  payment: PaymentViewDtoSchema,
  jobId: ObjectIdSchema,
});
export type AdminPaymentReconcileResultDto = z.infer<typeof AdminPaymentReconcileResultDtoSchema>;

export async function computeRetryPaymentPayloadHash(
  orderId: string,
  input: RetryOrderPaymentInput,
): Promise<string> {
  return computePayloadHash({
    action: 'retry-payment',
    orderId,
    expectedVersion: input.expectedVersion,
  });
}

export async function computeAdminRefundRetryPayloadHash(
  refundId: string,
  input: AdminRefundRetryInput,
): Promise<string> {
  return computePayloadHash({
    action: 'admin-refund-retry',
    refundId,
    reason: input.reason.trim(),
    expectedVersion: input.expectedVersion,
  });
}

export async function computeAdminPaymentReconcilePayloadHash(
  paymentAttemptId: string,
  input: AdminPaymentReconcileInput,
): Promise<string> {
  return computePayloadHash({
    action: 'admin-payment-reconcile',
    paymentAttemptId,
    reason: input.reason.trim(),
    expectedVersion: input.expectedVersion,
  });
}
