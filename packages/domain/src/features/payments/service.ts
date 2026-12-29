import crypto from 'node:crypto';
import { Types } from 'mongoose';
import {
  AdminPaymentReconcileInputSchema,
  AdminPaymentReconcileResultDtoSchema,
  AdminPaymentsQuerySchema,
  AdminRefundRetryInputSchema,
  AdminRefundRetryResultDtoSchema,
  AdminRefundsQuerySchema,
  DEFAULT_WORK_LEASE_CONFIG,
  IdempotencyKeySchema,
  ObjectIdSchema,
  OrderPaymentStateDtoSchema,
  RetryOrderPaymentInputSchema,
  RetryOrderPaymentResultDtoSchema,
  StripeWebhookAckDtoSchema,
  computeAdminPaymentReconcilePayloadHash,
  computeAdminRefundRetryPayloadHash,
  computeRetryPaymentPayloadHash,
  type AdminPaymentReconcileInput,
  type AdminPaymentReconcileResultDto,
  type AdminRefundRetryInput,
  type AdminRefundRetryResultDto,
  type CorrelationId,
  type OrderPaymentStateDto,
  type PaginationMeta,
  type PaymentViewDto,
  type RefundReasonType,
  type RefundViewDto,
  type RetryOrderPaymentInput,
  type RetryOrderPaymentResultDto,
  type StripeWebhookAckDto,
} from '@quickcart/contracts';
import {
  StripeGatewayError,
  type StripePaymentTransport,
  type VerifiedStripeRefund,
} from '@quickcart/integrations';
import {
  appendAuditLog,
  appendInventoryMovement,
  appendOrderStatusHistory,
  attachStripeCheckoutSessionAtomic,
  attachStripeRefundIdAtomic,
  cancelPendingOrderOnExpiryAtomic,
  claimNextDueWebhookEvent,
  commitActiveReservationAtomic,
  commitGroceryItemReservedAtomic,
  completeLeasedWebhookEvent,
  confirmOrderWithPrimaryPaymentAtomic,
  createPaymentAttemptDocument,
  enqueueEventOutbox,
  enqueueOperationJob,
  failLeasedWebhookEvent,
  findAuditLogByOperationKey,
  findInventoryReservationByOrderId,
  findOrderByIdForCustomerLean,
  findOrderByIdLean,
  findOrdersMapByIds,
  findPaymentAttemptByIdLean,
  findPaymentAttemptByOrderAndIdempotencyKey,
  findPaymentAttemptByStripeChargeId,
  findPaymentAttemptByStripePaymentIntentId,
  findPaymentAttemptByStripeSessionId,
  findPaymentAttemptsByOrderId,
  findPrimaryPaidAttemptForOrder,
  findRefundByIdLean,
  findRefundByPaymentAttemptIdLean,
  findRefundByStripeRefundIdLean,
  findRefundsByOrderId,
  findUserByIdLean,
  insertVerifiedWebhookEventInbox,
  listAdminPayments,
  listAdminRefunds,
  markOrderPaymentStatusFailedAtomic,
  markPaymentAttemptPaidAtomic,
  markRefundFailedAtomic,
  markRefundSucceededAtomic,
  markStripeAttemptTerminalFailureAtomic,
  recoverExpiredWebhookLeases,
  releaseActiveReservationAtomic,
  releaseGroceryItemReservedAtomic,
  renewWebhookEventLease,
  retryFailedRefundWithVersionAtomic,
  supersedeOpenPaymentAttemptsForOrderAtomic,
  syncOrderPaymentStatusForRefundAtomic,
  updateOrderForPaymentRetryAtomic,
  upsertFullRefundObligationAtomic,
  withTransaction,
  type OrderRecord,
  type PaymentAttemptRecord,
  type PersistenceSession,
  type RefundRecord,
  type UserRecord,
  type WebhookEventRecord,
} from '@quickcart/persistence';
import { WorkExecutionError, withPeriodicLeaseRenewal } from '../../durable-work.js';
import { sharedOperationalMetrics } from '../../observability.js';
import { resolveStoreDisplayConfig } from '../catalog/actor.js';
import { convertCalendarDateRangeToUtcBounds } from '../catalog/rules.js';
import { toOrderSummaryDto } from '../checkout/dto.js';
import { RESERVATION_EXPIRY_REASON } from '../checkout/rules.js';
import {
  createPersistentNotificationWithOutbox,
  notifyActiveAdminsWithOutbox,
} from '../notifications/service.js';
import { computePaymentFilterDigest, decodePaymentCursor, encodePaymentCursor } from './cursor.js';
import { toPaymentViewDto, toRefundViewDto } from './dto.js';
import { PaymentsDomainError } from './errors.js';

export interface PaymentCommandContext {
  correlationId: CorrelationId;
  idempotencyKey?: string | null;
  appOrigin: string;
  gateway: StripePaymentTransport;
  now?: Date;
}

export interface AdminPaymentCommandContext {
  correlationId: CorrelationId;
  idempotencyKey?: string | null;
  now?: Date;
}

function shortStableDigest(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 24);
}

function parseOptionalObjectId(raw: string | null | undefined): Types.ObjectId | null {
  if (!raw) {
    return null;
  }
  const parsed = ObjectIdSchema.safeParse(raw);
  return parsed.success ? new Types.ObjectId(parsed.data) : null;
}

function normalizeOrigin(appOrigin: string): string {
  return appOrigin.replace(/\/+$/, '');
}

async function assertActiveCustomerForPayments(
  customerId: string,
  session?: PersistenceSession,
): Promise<UserRecord> {
  const parsed = ObjectIdSchema.safeParse(customerId);
  if (!parsed.success) {
    throw new PaymentsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  const actor = await findUserByIdLean(parsed.data, session);
  if (!actor) {
    throw new PaymentsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new PaymentsDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This account has been suspended.',
    });
  }
  if (actor.role !== 'customer' || actor.status !== 'Active') {
    throw new PaymentsDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active customer access is required.',
    });
  }
  return actor;
}

async function assertActiveAdminForPayments(
  adminId: string,
  session?: PersistenceSession,
): Promise<UserRecord> {
  const parsed = ObjectIdSchema.safeParse(adminId);
  if (!parsed.success) {
    throw new PaymentsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  const actor = await findUserByIdLean(parsed.data, session);
  if (!actor) {
    throw new PaymentsDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new PaymentsDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Account has been suspended.',
    });
  }
  if (actor.role !== 'admin' || actor.status !== 'Active') {
    throw new PaymentsDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active administrator access is required.',
    });
  }
  return actor;
}

function buildMissingOrInvalidKeyError(label: string): PaymentsDomainError {
  return new PaymentsDomainError({
    httpStatus: 400,
    code: 'IDEMPOTENCY_KEY_REQUIRED',
    message: `A valid Idempotency-Key header (16–128 visible ASCII characters) is required for ${label}.`,
  });
}

// ---------------------------------------------------------------------------
// Stripe Hosted Checkout Session Creation (outside DB transactions)
// ---------------------------------------------------------------------------

export async function createStripeCheckoutSessionForAttempt(params: {
  paymentAttemptId: string | Types.ObjectId;
  appOrigin: string;
  gateway: StripePaymentTransport;
  now?: Date;
}): Promise<{
  created: boolean;
  checkoutUrl: string | null;
  stripeSessionId: string | null;
}> {
  const now = params.now ?? new Date();
  const attempt = await findPaymentAttemptByIdLean(params.paymentAttemptId);
  if (!attempt || attempt.method !== 'stripe') {
    return { created: false, checkoutUrl: null, stripeSessionId: null };
  }

  if (attempt.status !== 'Pending' && attempt.status !== 'Processing') {
    return {
      created: false,
      checkoutUrl: null,
      stripeSessionId: attempt.stripeSessionId ?? null,
    };
  }

  const order = await findOrderByIdLean(attempt.orderId);
  if (
    !order ||
    order.orderStatus !== 'Pending' ||
    order.reservationExpiresAt.getTime() < now.getTime()
  ) {
    return {
      created: false,
      checkoutUrl: null,
      stripeSessionId: attempt.stripeSessionId ?? null,
    };
  }

  if (attempt.stripeSessionId && attempt.checkoutUrl) {
    return {
      created: false,
      checkoutUrl: attempt.checkoutUrl,
      stripeSessionId: attempt.stripeSessionId,
    };
  }

  if (!params.gateway.isApiConfigured()) {
    throw new StripeGatewayError({
      code: 'PROVIDER_NOT_READY',
      message: 'Stripe API secret key is not configured.',
      retryable: false,
    });
  }

  const customer = await findUserByIdLean(order.customerId);
  const origin = normalizeOrigin(params.appOrigin);
  const orderIdHex = order._id.toHexString();
  const attemptIdHex = attempt._id.toHexString();
  const providerIdempotencyKey =
    attempt.providerIdempotencyKey ?? `stripe-session:${orderIdHex}:${attemptIdHex}`;

  const session = await params.gateway.createCheckoutSession({
    orderId: orderIdHex,
    orderNumber: order.orderNumber,
    paymentAttemptId: attemptIdHex,
    attemptNumber: attempt.attemptNumber ?? 1,
    customerId: order.customerId.toHexString(),
    ...(customer?.email ? { customerEmail: customer.email } : {}),
    currency: attempt.currency,
    totalMinor: attempt.amountMinor,
    deliveryFeeMinor: order.pricing.deliveryFeeMinor,
    taxMinor: order.pricing.taxMinor,
    items: order.items.map((item) => ({
      name: item.name,
      unit: item.unit,
      unitPriceMinor: item.unitPriceMinor,
      quantity: item.quantity,
    })),
    expiresAtUnixSec: Math.floor(order.reservationExpiresAt.getTime() / 1000),
    successUrl: `${origin}/payment/return?orderId=${encodeURIComponent(orderIdHex)}&session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${origin}/orders/${encodeURIComponent(orderIdHex)}/payment`,
    idempotencyKey: providerIdempotencyKey,
  });

  const sessionExpiresAt = session.expiresAtUnixSec
    ? new Date(session.expiresAtUnixSec * 1000)
    : order.reservationExpiresAt;

  const updated = await attachStripeCheckoutSessionAtomic({
    paymentAttemptId: attempt._id,
    stripeSessionId: session.id,
    stripePaymentIntentId: session.paymentIntentId,
    checkoutUrl: session.url,
    sessionExpiresAt,
  });

  return {
    created: true,
    checkoutUrl: updated?.checkoutUrl ?? session.url ?? null,
    stripeSessionId: session.id,
  };
}

// ---------------------------------------------------------------------------
// Authoritative Stripe Settlement, Excess/Late Auto-Refund & Stock Commit
// ---------------------------------------------------------------------------

export interface VerifyAndSettleOutcome {
  outcome:
    | 'Confirmed'
    | 'AlreadyPaid'
    | 'RefundQueued'
    | 'Quarantined'
    | 'Expired'
    | 'Failed'
    | 'StillPending'
    | 'NotFound';
  orderId?: string;
  paymentAttemptId?: string;
  refundId?: string;
}

async function resolveStripeAttemptCandidate(params: {
  paymentAttemptId?: string | Types.ObjectId;
  stripeSessionId?: string;
  stripePaymentIntentId?: string;
  stripeChargeId?: string;
}): Promise<PaymentAttemptRecord | null> {
  if (params.paymentAttemptId) {
    const byId = await findPaymentAttemptByIdLean(params.paymentAttemptId);
    if (byId) {
      return byId;
    }
  }
  if (params.stripeSessionId) {
    const bySession = await findPaymentAttemptByStripeSessionId(params.stripeSessionId);
    if (bySession) {
      return bySession;
    }
  }
  if (params.stripePaymentIntentId) {
    const byPi = await findPaymentAttemptByStripePaymentIntentId(params.stripePaymentIntentId);
    if (byPi) {
      return byPi;
    }
  }
  if (params.stripeChargeId) {
    const byCharge = await findPaymentAttemptByStripeChargeId(params.stripeChargeId);
    if (byCharge) {
      return byCharge;
    }
  }
  return null;
}

async function quarantinePaymentSettlementMismatch(params: {
  attempt: PaymentAttemptRecord;
  failureCode: string;
  failureReason: string;
  settledAmountMinor?: number | null;
  stripeSessionId?: string | null;
  stripePaymentIntentId?: string | null;
  stripeChargeId?: string | null;
  correlationId: CorrelationId;
  now: Date;
}): Promise<void> {
  await withTransaction(async (session) => {
    await markStripeAttemptTerminalFailureAtomic({
      paymentAttemptId: params.attempt._id,
      nextStatus: 'Failed',
      failureCode: params.failureCode,
      failureReason: params.failureReason,
      ...(params.stripeSessionId !== undefined ? { stripeSessionId: params.stripeSessionId } : {}),
      ...(params.stripePaymentIntentId !== undefined
        ? { stripePaymentIntentId: params.stripePaymentIntentId }
        : {}),
      ...(params.stripeChargeId !== undefined ? { stripeChargeId: params.stripeChargeId } : {}),
      ...(params.settledAmountMinor !== undefined
        ? { settledAmountMinor: params.settledAmountMinor }
        : {}),
      now: params.now,
      session,
    });

    await markOrderPaymentStatusFailedAtomic({
      orderId: params.attempt.orderId,
      paymentAttemptId: params.attempt._id,
      session,
    });

    await appendAuditLog(
      {
        actorType: 'System',
        actorId: null,
        action: 'payment.settlement_quarantined',
        entityType: 'PaymentAttempt',
        entityId: params.attempt._id.toHexString(),
        after: {
          orderId: params.attempt.orderId.toHexString(),
          failureCode: params.failureCode,
          expectedAmountMinor: params.attempt.amountMinor,
          expectedCurrency: params.attempt.currency,
          observedAmountMinor: params.settledAmountMinor ?? null,
        },
        reason: params.failureReason,
        correlationId: params.correlationId,
        operationKey: `pay-quarantine:${params.attempt._id.toHexString()}:${shortStableDigest(params.failureCode)}`,
        occurredAt: params.now,
      },
      session,
    );

    await notifyActiveAdminsWithOutbox(
      {
        baseEventId: `pay-quarantine:${params.attempt._id.toHexString()}:${shortStableDigest(params.failureCode)}`,
        type: 'payments.settlement_mismatch',
        title: 'Payment settlement mismatch detected',
        body: 'An online payment settlement check failed verification and requires admin review.',
        resourceType: 'Order',
        resourceId: params.attempt.orderId,
      },
      session,
    );
  });
}

async function commitOrQueueRefundWithinTransaction(params: {
  attemptId: Types.ObjectId;
  orderId: Types.ObjectId;
  verifiedAmountMinor: number;
  stripeSessionId: string | null;
  stripePaymentIntentId: string | null;
  stripeChargeId: string | null;
  source: string;
  correlationId: CorrelationId;
  now: Date;
}): Promise<VerifyAndSettleOutcome> {
  let outcome: VerifyAndSettleOutcome | undefined;

  await withTransaction(async (session) => {
    const [txOrder, txAttempt, txReservation, existingPrimary, existingRefund] = await Promise.all([
      findOrderByIdLean(params.orderId, session),
      findPaymentAttemptByIdLean(params.attemptId, session),
      findInventoryReservationByOrderId(params.orderId, session),
      findPrimaryPaidAttemptForOrder(params.orderId, session),
      findRefundByPaymentAttemptIdLean(params.attemptId, session),
    ]);

    if (!txOrder || !txAttempt) {
      outcome = { outcome: 'NotFound' };
      return;
    }

    if (txAttempt.status === 'Paid') {
      if (txAttempt.isPrimary) {
        outcome = {
          outcome: 'AlreadyPaid',
          orderId: txOrder._id.toHexString(),
          paymentAttemptId: txAttempt._id.toHexString(),
        };
        return;
      }

      if (existingRefund) {
        await enqueueOperationJob(
          {
            jobType: 'RefundSubmit',
            operationKey: `refund-submit:${existingRefund._id.toHexString()}:v${existingRefund.providerOperationVersion}`,
            aggregateType: 'Refund',
            aggregateId: existingRefund._id.toHexString(),
            payload: {
              refundId: existingRefund._id.toHexString(),
              orderId: txOrder._id.toHexString(),
              paymentAttemptId: txAttempt._id.toHexString(),
              providerIdempotencyKey: existingRefund.providerIdempotencyKey,
              providerOperationVersion: existingRefund.providerOperationVersion,
            },
          },
          session,
        );
        outcome = {
          outcome: 'RefundQueued',
          orderId: txOrder._id.toHexString(),
          paymentAttemptId: txAttempt._id.toHexString(),
          refundId: existingRefund._id.toHexString(),
        };
        return;
      }
    }

    const canConfirmPrimary =
      !existingPrimary &&
      txOrder.orderStatus === 'Pending' &&
      txOrder.paymentStatus !== 'Paid' &&
      txReservation !== null &&
      txReservation.status === 'Active' &&
      txReservation.expiresAt.getTime() >= params.now.getTime();

    if (canConfirmPrimary && txReservation) {
      const committedReservation = await commitActiveReservationAtomic(
        txReservation._id,
        params.now,
        session,
      );

      if (committedReservation) {
        const sortedItems = [...committedReservation.items].sort((a, b) =>
          a.productId.toHexString().localeCompare(b.productId.toHexString()),
        );

        for (const item of sortedItems) {
          const commitRes = await commitGroceryItemReservedAtomic({
            productId: item.productId,
            quantity: item.quantity,
            session,
          });
          if (!commitRes.committed) {
            throw new Error(
              `Stock commit failed for product ${item.productId.toHexString()}: ${commitRes.reason}`,
            );
          }

          await appendInventoryMovement(
            {
              productId: item.productId,
              orderId: txOrder._id,
              reservationId: committedReservation._id,
              type: 'Commit',
              onHandDelta: -item.quantity,
              reservedDelta: -item.quantity,
              onHandAfter: commitRes.item.onHand,
              reservedAfter: commitRes.item.reserved,
              operationKey: `commit:${txOrder._id.toHexString()}:${txAttempt._id.toHexString()}:${item.productId.toHexString()}`,
              actorType: 'System',
              actorId: null,
              reason: 'Committed stock upon verified Stripe payment confirmation.',
              occurredAt: params.now,
            },
            session,
          );
        }

        if (txAttempt.status !== 'Paid') {
          await markPaymentAttemptPaidAtomic({
            paymentAttemptId: txAttempt._id,
            isPrimary: true,
            settledAmountMinor: params.verifiedAmountMinor,
            stripeSessionId: params.stripeSessionId,
            stripePaymentIntentId: params.stripePaymentIntentId,
            stripeChargeId: params.stripeChargeId,
            now: params.now,
            session,
          });
        }

        await supersedeOpenPaymentAttemptsForOrderAtomic({
          orderId: txOrder._id,
          excludeAttemptId: txAttempt._id,
          now: params.now,
          session,
        });

        const confirmedOrder = await confirmOrderWithPrimaryPaymentAtomic({
          orderId: txOrder._id,
          paymentAttemptId: txAttempt._id,
          now: params.now,
          session,
        });

        if (!confirmedOrder) {
          throw new Error(`Order ${txOrder._id.toHexString()} could not be confirmed atomically.`);
        }

        await appendOrderStatusHistory(
          {
            orderId: txOrder._id,
            fromStatus: 'Pending',
            toStatus: 'Confirmed',
            actorType: 'System',
            actorId: null,
            reason: 'Stripe payment verified; reserved stock committed and order confirmed.',
            operationKey: `order-confirm:${txOrder._id.toHexString()}:${txAttempt._id.toHexString()}`,
            occurredAt: params.now,
          },
          session,
        );

        await appendAuditLog(
          {
            actorType: 'System',
            actorId: null,
            action: 'order.payment_confirmed',
            entityType: 'Order',
            entityId: txOrder._id.toHexString(),
            before: {
              orderStatus: txOrder.orderStatus,
              paymentStatus: txOrder.paymentStatus,
            },
            after: {
              orderStatus: confirmedOrder.orderStatus,
              paymentStatus: confirmedOrder.paymentStatus,
              primaryPaymentAttemptId: txAttempt._id.toHexString(),
              settledAmountMinor: params.verifiedAmountMinor,
              source: params.source,
            },
            reason: 'Stripe payment verified and order confirmed.',
            correlationId: params.correlationId,
            operationKey: `audit-pay-confirm:${txOrder._id.toHexString()}:${txAttempt._id.toHexString()}`,
            occurredAt: params.now,
          },
          session,
        );

        await enqueueEventOutbox(
          {
            eventId: `order-confirmed:${txOrder._id.toHexString()}:v${confirmedOrder.version}`,
            eventType: 'orders.confirmed',
            aggregateType: 'Order',
            aggregateId: txOrder._id.toHexString(),
            aggregateVersion: confirmedOrder.version,
            audience: {
              kind: 'user',
              userIds: [txOrder.customerId.toHexString()],
            },
            payload: {
              orderId: txOrder._id.toHexString(),
              orderNumber: txOrder.orderNumber,
              orderStatus: confirmedOrder.orderStatus,
              paymentStatus: confirmedOrder.paymentStatus,
              primaryPaymentAttemptId: txAttempt._id.toHexString(),
            },
          },
          session,
        );

        await createPersistentNotificationWithOutbox(
          {
            userId: txOrder.customerId,
            type: 'payments.paid',
            title: `Payment received for ${txOrder.orderNumber}`,
            body: `Payment for order ${txOrder.orderNumber} succeeded.`,
            resourceType: 'PaymentAttempt',
            resourceId: txAttempt._id,
            eventId: `pay-paid:${txAttempt._id.toHexString()}`,
          },
          session,
        );

        await createPersistentNotificationWithOutbox(
          {
            userId: txOrder.customerId,
            type: 'orders.confirmed',
            title: `Order ${txOrder.orderNumber} confirmed`,
            body: `Your order ${txOrder.orderNumber} is confirmed and queued for preparation.`,
            resourceType: 'Order',
            resourceId: txOrder._id,
            eventId: `order-confirmed:${txOrder._id.toHexString()}:v${confirmedOrder.version}`,
          },
          session,
        );

        outcome = {
          outcome: 'Confirmed',
          orderId: txOrder._id.toHexString(),
          paymentAttemptId: txAttempt._id.toHexString(),
        };
        return;
      }
    }

    // LatePayment or ExcessPayment path:
    // If reservation is stale/overdue & order is still Pending with no primary paid attempt,
    // immediately release stock and cancel the order before recording the late refund obligation.
    if (
      !existingPrimary &&
      txOrder.orderStatus === 'Pending' &&
      txReservation &&
      txReservation.status === 'Active' &&
      txReservation.expiresAt.getTime() < params.now.getTime()
    ) {
      const releasedRes = await releaseActiveReservationAtomic(
        txReservation._id,
        params.now,
        session,
      );
      if (releasedRes) {
        const sortedReleaseItems = [...releasedRes.items].sort((a, b) =>
          a.productId.toHexString().localeCompare(b.productId.toHexString()),
        );
        for (const item of sortedReleaseItems) {
          const releaseOutcome = await releaseGroceryItemReservedAtomic({
            productId: item.productId,
            quantity: item.quantity,
            session,
          });
          if (!releaseOutcome.released) {
            throw new Error(
              `Failed to release expired stock on late payment for product ${item.productId.toHexString()}: ${releaseOutcome.reason}`,
            );
          }

          await appendInventoryMovement(
            {
              productId: item.productId,
              orderId: txOrder._id,
              reservationId: releasedRes._id,
              type: 'Release',
              onHandDelta: 0,
              reservedDelta: -item.quantity,
              onHandAfter: releaseOutcome.item.onHand,
              reservedAfter: releaseOutcome.item.reserved,
              operationKey: `release:${txOrder._id.toHexString()}:${releasedRes._id.toHexString()}:${item.productId.toHexString()}`,
              actorType: 'System',
              actorId: null,
              reason: RESERVATION_EXPIRY_REASON,
              occurredAt: params.now,
            },
            session,
          );
        }

        const cancelledOrder = await cancelPendingOrderOnExpiryAtomic(
          txOrder._id,
          params.now,
          RESERVATION_EXPIRY_REASON,
          session,
        );
        if (cancelledOrder) {
          await appendOrderStatusHistory(
            {
              orderId: cancelledOrder._id,
              fromStatus: 'Pending',
              toStatus: 'Cancelled',
              actorType: 'System',
              actorId: null,
              reason: RESERVATION_EXPIRY_REASON,
              operationKey: `order-expire:${cancelledOrder._id.toHexString()}:${releasedRes._id.toHexString()}`,
              occurredAt: params.now,
            },
            session,
          );
        }
      }
    }

    if (txAttempt.status !== 'Paid') {
      await markPaymentAttemptPaidAtomic({
        paymentAttemptId: txAttempt._id,
        isPrimary: false,
        settledAmountMinor: params.verifiedAmountMinor,
        stripeSessionId: params.stripeSessionId,
        stripePaymentIntentId: params.stripePaymentIntentId,
        stripeChargeId: params.stripeChargeId,
        now: params.now,
        session,
      });
    }

    const isExcess = Boolean(
      existingPrimary || txOrder.paymentStatus === 'Paid' || txOrder.orderStatus === 'Confirmed',
    );
    const reasonType: RefundReasonType = isExcess ? 'ExcessPayment' : 'LatePayment';
    const refundReason = isExcess
      ? 'Automatic full refund for duplicate paid checkout attempt on an already-paid order.'
      : 'Automatic full refund for late payment received after reservation expiration or order cancellation.';

    const refundRes = await upsertFullRefundObligationAtomic(
      {
        orderId: txOrder._id,
        paymentAttemptId: txAttempt._id,
        customerId: txOrder.customerId,
        reasonType,
        reason: refundReason,
        amountMinor: params.verifiedAmountMinor,
        currency: txAttempt.currency,
        initiatedBy: null,
      },
      session,
    );

    if (!isExcess) {
      await syncOrderPaymentStatusForRefundAtomic({
        orderId: txOrder._id,
        targetPaymentStatus: 'RefundPending',
        session,
      });
    }

    await enqueueOperationJob(
      {
        jobType: 'RefundSubmit',
        operationKey: `refund-submit:${refundRes.record._id.toHexString()}:v${refundRes.record.providerOperationVersion}`,
        aggregateType: 'Refund',
        aggregateId: refundRes.record._id.toHexString(),
        payload: {
          refundId: refundRes.record._id.toHexString(),
          orderId: txOrder._id.toHexString(),
          paymentAttemptId: txAttempt._id.toHexString(),
          providerIdempotencyKey: refundRes.record.providerIdempotencyKey,
          providerOperationVersion: refundRes.record.providerOperationVersion,
        },
      },
      session,
    );

    if (refundRes.created) {
      await appendAuditLog(
        {
          actorType: 'System',
          actorId: null,
          action: 'payment.auto_refund_queued',
          entityType: 'Refund',
          entityId: refundRes.record._id.toHexString(),
          after: {
            orderId: txOrder._id.toHexString(),
            paymentAttemptId: txAttempt._id.toHexString(),
            reasonType,
            amountMinor: params.verifiedAmountMinor,
            source: params.source,
          },
          reason: refundReason,
          correlationId: params.correlationId,
          operationKey: `audit-auto-refund:${refundRes.record._id.toHexString()}`,
          occurredAt: params.now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `refund-queued:${refundRes.record._id.toHexString()}:v1`,
          eventType: 'refunds.queued',
          aggregateType: 'Refund',
          aggregateId: refundRes.record._id.toHexString(),
          aggregateVersion: refundRes.record.version,
          audience: {
            kind: 'users',
            userIds: [txOrder.customerId.toHexString()],
          },
          payload: {
            refundId: refundRes.record._id.toHexString(),
            orderId: txOrder._id.toHexString(),
            orderNumber: txOrder.orderNumber,
            paymentAttemptId: txAttempt._id.toHexString(),
            reasonType,
            status: refundRes.record.status,
            amountMinor: refundRes.record.amountMinor,
            currency: refundRes.record.currency,
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: txOrder.customerId,
          type: 'payments.refund_queued',
          title: `Refund queued for ${txOrder.orderNumber}`,
          body: `A full refund has been queued for order ${txOrder.orderNumber}.`,
          resourceType: 'Refund',
          resourceId: refundRes.record._id,
          eventId: `refund-queued:${refundRes.record._id.toHexString()}:v1`,
        },
        session,
      );
    }

    outcome = {
      outcome: 'RefundQueued',
      orderId: txOrder._id.toHexString(),
      paymentAttemptId: txAttempt._id.toHexString(),
      refundId: refundRes.record._id.toHexString(),
    };
  });

  return outcome ?? { outcome: 'NotFound' };
}

export async function verifyAndSettleStripeAttempt(params: {
  paymentAttemptId?: string | Types.ObjectId;
  stripeSessionId?: string;
  stripePaymentIntentId?: string;
  stripeChargeId?: string;
  gateway: StripePaymentTransport;
  source: 'webhook' | 'reconcile' | 'retry_precheck' | 'return_poll';
  markFailedOnUnpaidCanceled?: boolean;
  correlationId: CorrelationId;
  now?: Date;
}): Promise<VerifyAndSettleOutcome> {
  const now = params.now ?? new Date();
  const attempt = await resolveStripeAttemptCandidate({
    ...(params.paymentAttemptId ? { paymentAttemptId: params.paymentAttemptId } : {}),
    ...(params.stripeSessionId ? { stripeSessionId: params.stripeSessionId } : {}),
    ...(params.stripePaymentIntentId
      ? { stripePaymentIntentId: params.stripePaymentIntentId }
      : {}),
    ...(params.stripeChargeId ? { stripeChargeId: params.stripeChargeId } : {}),
  });

  if (!attempt) {
    return { outcome: 'NotFound' };
  }
  if (attempt.method !== 'stripe') {
    return {
      outcome: 'StillPending',
      orderId: attempt.orderId.toHexString(),
      paymentAttemptId: attempt._id.toHexString(),
    };
  }

  const order = await findOrderByIdLean(attempt.orderId);
  if (!order) {
    return { outcome: 'NotFound' };
  }

  if (attempt.status === 'Paid') {
    if (attempt.isPrimary) {
      return {
        outcome: 'AlreadyPaid',
        orderId: order._id.toHexString(),
        paymentAttemptId: attempt._id.toHexString(),
      };
    }
    const existingRefund = await findRefundByPaymentAttemptIdLean(attempt._id);
    if (existingRefund) {
      return {
        outcome: 'RefundQueued',
        orderId: order._id.toHexString(),
        paymentAttemptId: attempt._id.toHexString(),
        refundId: existingRefund._id.toHexString(),
      };
    }
  }

  if (!params.gateway.isApiConfigured()) {
    throw new StripeGatewayError({
      code: 'PROVIDER_NOT_READY',
      message: 'Stripe API key is not configured for payment verification.',
      retryable: false,
    });
  }

  const sessionId = params.stripeSessionId ?? attempt.stripeSessionId ?? null;
  const piId = params.stripePaymentIntentId ?? attempt.stripePaymentIntentId ?? null;

  if (sessionId) {
    const session = await params.gateway.retrieveCheckoutSession(sessionId);
    const metaOrderId = session.metadata.orderId;
    const metaAttemptId = session.metadata.paymentAttemptId;
    if (
      (metaOrderId && metaOrderId !== order._id.toHexString()) ||
      (metaAttemptId && metaAttemptId !== attempt._id.toHexString())
    ) {
      await quarantinePaymentSettlementMismatch({
        attempt,
        failureCode: 'METADATA_MISMATCH',
        failureReason:
          'Stripe Checkout Session metadata does not match the target order or attempt.',
        stripeSessionId: session.id,
        stripePaymentIntentId: session.paymentIntentId,
        stripeChargeId: session.chargeId,
        correlationId: params.correlationId,
        now,
      });
      return {
        outcome: 'Quarantined',
        orderId: order._id.toHexString(),
        paymentAttemptId: attempt._id.toHexString(),
      };
    }

    const effectivePiId = session.paymentIntentId ?? piId;
    let effectiveChargeId = session.chargeId;

    if (session.paymentStatus === 'paid') {
      if (!effectiveChargeId && effectivePiId) {
        const pi = await params.gateway.retrievePaymentIntent(effectivePiId).catch(() => null);
        effectiveChargeId = pi?.latestChargeId ?? null;
      }

      if (
        session.amountTotal === null ||
        session.amountTotal !== attempt.amountMinor ||
        !session.currency ||
        session.currency !== attempt.currency
      ) {
        await quarantinePaymentSettlementMismatch({
          attempt,
          failureCode: 'AMOUNT_MISMATCH',
          failureReason: `Stripe settled amount/currency (${session.amountTotal ?? 'null'} ${session.currency ?? 'null'}) does not match attempt (${attempt.amountMinor} ${attempt.currency}).`,
          settledAmountMinor: session.amountTotal,
          stripeSessionId: session.id,
          stripePaymentIntentId: effectivePiId,
          stripeChargeId: effectiveChargeId,
          correlationId: params.correlationId,
          now,
        });
        return {
          outcome: 'Quarantined',
          orderId: order._id.toHexString(),
          paymentAttemptId: attempt._id.toHexString(),
        };
      }

      return commitOrQueueRefundWithinTransaction({
        attemptId: attempt._id,
        orderId: order._id,
        verifiedAmountMinor: session.amountTotal,
        stripeSessionId: session.id,
        stripePaymentIntentId: effectivePiId,
        stripeChargeId: effectiveChargeId,
        source: params.source,
        correlationId: params.correlationId,
        now,
      });
    }

    if (session.status === 'expired') {
      await withTransaction(async (txSession) => {
        await markStripeAttemptTerminalFailureAtomic({
          paymentAttemptId: attempt._id,
          nextStatus: 'Expired',
          failureCode: 'SESSION_EXPIRED',
          failureReason: 'Stripe Checkout session expired before payment completed.',
          stripeSessionId: session.id,
          stripePaymentIntentId: effectivePiId,
          now,
          session: txSession,
        });
        await markOrderPaymentStatusFailedAtomic({
          orderId: order._id,
          paymentAttemptId: attempt._id,
          session: txSession,
        });
      });
      return {
        outcome: 'Expired',
        orderId: order._id.toHexString(),
        paymentAttemptId: attempt._id.toHexString(),
      };
    }

    if (params.markFailedOnUnpaidCanceled || session.paymentIntentStatus === 'canceled') {
      await withTransaction(async (txSession) => {
        await markStripeAttemptTerminalFailureAtomic({
          paymentAttemptId: attempt._id,
          nextStatus: 'Failed',
          failureCode: 'PAYMENT_FAILED',
          failureReason: 'Stripe payment did not succeed.',
          stripeSessionId: session.id,
          stripePaymentIntentId: effectivePiId,
          now,
          session: txSession,
        });
        await markOrderPaymentStatusFailedAtomic({
          orderId: order._id,
          paymentAttemptId: attempt._id,
          session: txSession,
        });
      });
      return {
        outcome: 'Failed',
        orderId: order._id.toHexString(),
        paymentAttemptId: attempt._id.toHexString(),
      };
    }

    return {
      outcome: 'StillPending',
      orderId: order._id.toHexString(),
      paymentAttemptId: attempt._id.toHexString(),
    };
  }

  if (piId) {
    const pi = await params.gateway.retrievePaymentIntent(piId);
    const metaOrderId = pi.metadata.orderId;
    const metaAttemptId = pi.metadata.paymentAttemptId;
    if (
      (metaOrderId && metaOrderId !== order._id.toHexString()) ||
      (metaAttemptId && metaAttemptId !== attempt._id.toHexString())
    ) {
      await quarantinePaymentSettlementMismatch({
        attempt,
        failureCode: 'METADATA_MISMATCH',
        failureReason: 'Stripe PaymentIntent metadata does not match the target order or attempt.',
        stripePaymentIntentId: pi.id,
        stripeChargeId: pi.latestChargeId,
        correlationId: params.correlationId,
        now,
      });
      return {
        outcome: 'Quarantined',
        orderId: order._id.toHexString(),
        paymentAttemptId: attempt._id.toHexString(),
      };
    }

    if (pi.status === 'succeeded') {
      if (pi.amountReceived !== attempt.amountMinor || pi.currency !== attempt.currency) {
        await quarantinePaymentSettlementMismatch({
          attempt,
          failureCode: 'AMOUNT_MISMATCH',
          failureReason: `Stripe PaymentIntent received amount (${pi.amountReceived} ${pi.currency}) does not match attempt (${attempt.amountMinor} ${attempt.currency}).`,
          settledAmountMinor: pi.amountReceived,
          stripePaymentIntentId: pi.id,
          stripeChargeId: pi.latestChargeId,
          correlationId: params.correlationId,
          now,
        });
        return {
          outcome: 'Quarantined',
          orderId: order._id.toHexString(),
          paymentAttemptId: attempt._id.toHexString(),
        };
      }

      return commitOrQueueRefundWithinTransaction({
        attemptId: attempt._id,
        orderId: order._id,
        verifiedAmountMinor: pi.amountReceived,
        stripeSessionId: attempt.stripeSessionId ?? null,
        stripePaymentIntentId: pi.id,
        stripeChargeId: pi.latestChargeId,
        source: params.source,
        correlationId: params.correlationId,
        now,
      });
    }

    if (params.markFailedOnUnpaidCanceled || pi.status === 'canceled') {
      await withTransaction(async (txSession) => {
        await markStripeAttemptTerminalFailureAtomic({
          paymentAttemptId: attempt._id,
          nextStatus: 'Failed',
          failureCode: 'PAYMENT_FAILED',
          failureReason: `Stripe PaymentIntent is in status "${pi.status}".`,
          stripePaymentIntentId: pi.id,
          stripeChargeId: pi.latestChargeId,
          now,
          session: txSession,
        });
        await markOrderPaymentStatusFailedAtomic({
          orderId: order._id,
          paymentAttemptId: attempt._id,
          session: txSession,
        });
      });
      return {
        outcome: 'Failed',
        orderId: order._id.toHexString(),
        paymentAttemptId: attempt._id.toHexString(),
      };
    }
  }

  return {
    outcome: 'StillPending',
    orderId: order._id.toHexString(),
    paymentAttemptId: attempt._id.toHexString(),
  };
}

// ---------------------------------------------------------------------------
// Stripe Refund Submission & Reconciliation
// ---------------------------------------------------------------------------

async function applyVerifiedStripeRefundState(params: {
  refund: RefundRecord;
  verifiedRefund: VerifiedStripeRefund;
  correlationId: CorrelationId;
  now: Date;
}): Promise<void> {
  if (params.verifiedRefund.status === 'succeeded') {
    await withTransaction(async (session) => {
      const updated = await markRefundSucceededAtomic({
        refundId: params.refund._id,
        stripeRefundId: params.verifiedRefund.id,
        now: params.now,
        session,
      });
      if (!updated) {
        return;
      }

      await syncOrderPaymentStatusForRefundAtomic({
        orderId: updated.orderId,
        paymentAttemptId: updated.paymentAttemptId,
        targetPaymentStatus: 'Refunded',
        session,
      });

      await appendAuditLog(
        {
          actorType: 'System',
          actorId: null,
          action: 'refund.succeeded',
          entityType: 'Refund',
          entityId: updated._id.toHexString(),
          before: { status: params.refund.status },
          after: {
            status: updated.status,
            stripeRefundId: updated.stripeRefundId,
            providerOperationVersion: updated.providerOperationVersion,
            amountMinor: updated.amountMinor,
          },
          reason: 'Stripe refund succeeded.',
          correlationId: params.correlationId,
          operationKey: `audit-refund-ok:${updated._id.toHexString()}:v${updated.providerOperationVersion}`,
          occurredAt: params.now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `refund-succeeded:${updated._id.toHexString()}:v${updated.version}`,
          eventType: 'refunds.succeeded',
          aggregateType: 'Refund',
          aggregateId: updated._id.toHexString(),
          aggregateVersion: updated.version,
          audience: {
            kind: 'users',
            userIds: [updated.customerId.toHexString()],
          },
          payload: {
            refundId: updated._id.toHexString(),
            orderId: updated.orderId.toHexString(),
            paymentAttemptId: updated.paymentAttemptId.toHexString(),
            status: updated.status,
            amountMinor: updated.amountMinor,
            currency: updated.currency,
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: updated.customerId,
          type: 'payments.refund_succeeded',
          title: 'Refund completed',
          body: 'Your refund has been completed by the payment provider.',
          resourceType: 'Refund',
          resourceId: updated._id,
          eventId: `refund-succeeded:${updated._id.toHexString()}:v${updated.version}`,
        },
        session,
      );
    });
    return;
  }

  if (params.verifiedRefund.status === 'failed' || params.verifiedRefund.status === 'canceled') {
    const failureReason =
      params.verifiedRefund.failureReason ??
      `Stripe refund reported status "${params.verifiedRefund.status}".`;
    const failureCode =
      params.verifiedRefund.status === 'canceled' ? 'REFUND_CANCELED' : 'REFUND_PROVIDER_FAILED';

    await withTransaction(async (session) => {
      const updated = await markRefundFailedAtomic({
        refundId: params.refund._id,
        stripeRefundId: params.verifiedRefund.id,
        failureCode,
        failureReason,
        now: params.now,
        session,
      });
      if (!updated) {
        return;
      }

      await syncOrderPaymentStatusForRefundAtomic({
        orderId: updated.orderId,
        paymentAttemptId: updated.paymentAttemptId,
        targetPaymentStatus: 'RefundFailed',
        session,
      });

      await appendAuditLog(
        {
          actorType: 'System',
          actorId: null,
          action: 'refund.failed',
          entityType: 'Refund',
          entityId: updated._id.toHexString(),
          before: { status: params.refund.status },
          after: {
            status: updated.status,
            stripeRefundId: updated.stripeRefundId,
            failureCode,
            providerOperationVersion: updated.providerOperationVersion,
          },
          reason: failureReason,
          correlationId: params.correlationId,
          operationKey: `audit-refund-fail:${updated._id.toHexString()}:v${updated.providerOperationVersion}`,
          occurredAt: params.now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `refund-failed:${updated._id.toHexString()}:v${updated.version}`,
          eventType: 'refunds.failed',
          aggregateType: 'Refund',
          aggregateId: updated._id.toHexString(),
          aggregateVersion: updated.version,
          audience: {
            kind: 'users',
            userIds: [updated.customerId.toHexString()],
          },
          payload: {
            refundId: updated._id.toHexString(),
            orderId: updated.orderId.toHexString(),
            paymentAttemptId: updated.paymentAttemptId.toHexString(),
            status: updated.status,
            failureCode,
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: updated.customerId,
          type: 'payments.refund_failed',
          title: 'Refund requires attention',
          body: 'Your refund could not be completed automatically. Our team will follow up.',
          resourceType: 'Refund',
          resourceId: updated._id,
          eventId: `refund-failed:${updated._id.toHexString()}:v${updated.version}`,
        },
        session,
      );
    });
    return;
  }

  // Pending / requires_action: record stripeRefundId and queue a bounded reconciliation check
  await withTransaction(async (session) => {
    await attachStripeRefundIdAtomic({
      refundId: params.refund._id,
      stripeRefundId: params.verifiedRefund.id,
      session,
    });

    await enqueueOperationJob(
      {
        jobType: 'RefundReconcile',
        operationKey: `refund-reconcile:${params.refund._id.toHexString()}:v${params.refund.providerOperationVersion}:${shortStableDigest(params.verifiedRefund.id)}`,
        aggregateType: 'Refund',
        aggregateId: params.refund._id.toHexString(),
        nextAttemptAt: new Date(params.now.getTime() + 15_000),
        payload: {
          refundId: params.refund._id.toHexString(),
          orderId: params.refund.orderId.toHexString(),
          paymentAttemptId: params.refund.paymentAttemptId.toHexString(),
          stripeRefundId: params.verifiedRefund.id,
        },
      },
      session,
    );
  });
}

async function markRefundFailedWithoutStripeId(params: {
  refund: RefundRecord;
  failureCode: string;
  failureReason: string;
  correlationId: CorrelationId;
  now: Date;
}): Promise<void> {
  await withTransaction(async (session) => {
    const updated = await markRefundFailedAtomic({
      refundId: params.refund._id,
      failureCode: params.failureCode,
      failureReason: params.failureReason,
      now: params.now,
      session,
    });
    if (!updated) {
      return;
    }

    await syncOrderPaymentStatusForRefundAtomic({
      orderId: updated.orderId,
      paymentAttemptId: updated.paymentAttemptId,
      targetPaymentStatus: 'RefundFailed',
      session,
    });

    await appendAuditLog(
      {
        actorType: 'System',
        actorId: null,
        action: 'refund.failed',
        entityType: 'Refund',
        entityId: updated._id.toHexString(),
        before: { status: params.refund.status },
        after: {
          status: updated.status,
          failureCode: params.failureCode,
          providerOperationVersion: updated.providerOperationVersion,
        },
        reason: params.failureReason,
        correlationId: params.correlationId,
        operationKey: `audit-refund-fail:${updated._id.toHexString()}:v${updated.providerOperationVersion}`,
        occurredAt: params.now,
      },
      session,
    );

    await createPersistentNotificationWithOutbox(
      {
        userId: updated.customerId,
        type: 'payments.refund_failed',
        title: 'Refund requires attention',
        body: 'Your refund could not be submitted automatically. Our team will follow up.',
        resourceType: 'Refund',
        resourceId: updated._id,
        eventId: `refund-failed:${updated._id.toHexString()}:v${updated.version}`,
      },
      session,
    );
  });
}

export async function runPaymentSessionCreateJob(params: {
  paymentAttemptId: string;
  appOrigin: string;
  gateway: StripePaymentTransport;
  now?: Date;
}): Promise<void> {
  try {
    await createStripeCheckoutSessionForAttempt({
      paymentAttemptId: params.paymentAttemptId,
      appOrigin: params.appOrigin,
      gateway: params.gateway,
      ...(params.now ? { now: params.now } : {}),
    });
  } catch (error: unknown) {
    if (error instanceof StripeGatewayError) {
      throw new WorkExecutionError(error.message, error.code, error.retryable);
    }
    throw error;
  }
}

export async function runPaymentReconcileJob(params: {
  paymentAttemptId: string;
  stripeSessionId?: string;
  stripePaymentIntentId?: string;
  gateway: StripePaymentTransport;
  correlationId: CorrelationId;
  now?: Date;
}): Promise<VerifyAndSettleOutcome> {
  try {
    return await verifyAndSettleStripeAttempt({
      paymentAttemptId: params.paymentAttemptId,
      ...(params.stripeSessionId ? { stripeSessionId: params.stripeSessionId } : {}),
      ...(params.stripePaymentIntentId
        ? { stripePaymentIntentId: params.stripePaymentIntentId }
        : {}),
      gateway: params.gateway,
      source: 'reconcile',
      correlationId: params.correlationId,
      ...(params.now ? { now: params.now } : {}),
    });
  } catch (error: unknown) {
    if (error instanceof StripeGatewayError) {
      throw new WorkExecutionError(error.message, error.code, error.retryable);
    }
    throw error;
  }
}

export async function runRefundSubmitJob(params: {
  refundId: string;
  providerOperationVersion?: number;
  gateway: StripePaymentTransport;
  correlationId: CorrelationId;
  now?: Date;
}): Promise<void> {
  const now = params.now ?? new Date();
  const refund = await findRefundByIdLean(params.refundId);
  if (!refund || refund.status === 'Refunded') {
    return;
  }

  if (
    params.providerOperationVersion !== undefined &&
    params.providerOperationVersion !== refund.providerOperationVersion
  ) {
    return;
  }

  if (refund.stripeRefundId) {
    try {
      const retrieved = await params.gateway.retrieveRefund(refund.stripeRefundId);
      await applyVerifiedStripeRefundState({
        refund,
        verifiedRefund: retrieved,
        correlationId: params.correlationId,
        now,
      });
      return;
    } catch (error: unknown) {
      if (error instanceof StripeGatewayError) {
        if (error.retryable) {
          throw new WorkExecutionError(error.message, error.code, true);
        }
        await markRefundFailedWithoutStripeId({
          refund,
          failureCode: error.code,
          failureReason: error.message,
          correlationId: params.correlationId,
          now,
        });
        return;
      }
      throw error;
    }
  }

  const attempt = await findPaymentAttemptByIdLean(refund.paymentAttemptId);
  if (!attempt) {
    await markRefundFailedWithoutStripeId({
      refund,
      failureCode: 'PAYMENT_ATTEMPT_MISSING',
      failureReason: 'PaymentAttempt referenced by this refund could not be found.',
      correlationId: params.correlationId,
      now,
    });
    return;
  }

  let paymentIntentId = attempt.stripePaymentIntentId ?? undefined;
  let chargeId = attempt.stripeChargeId ?? undefined;

  if (!paymentIntentId && !chargeId && attempt.stripeSessionId) {
    try {
      const session = await params.gateway.retrieveCheckoutSession(attempt.stripeSessionId);
      paymentIntentId = session.paymentIntentId ?? undefined;
      chargeId = session.chargeId ?? undefined;
    } catch (error: unknown) {
      if (error instanceof StripeGatewayError && error.retryable) {
        throw new WorkExecutionError(error.message, error.code, true);
      }
    }
  }

  if (!paymentIntentId && !chargeId) {
    await markRefundFailedWithoutStripeId({
      refund,
      failureCode: 'MISSING_PROVIDER_TARGET',
      failureReason:
        'PaymentAttempt does not have a Stripe PaymentIntent or Charge identifier to refund.',
      correlationId: params.correlationId,
      now,
    });
    return;
  }

  try {
    const stripeRefund = await params.gateway.createRefund({
      ...(paymentIntentId ? { paymentIntentId } : {}),
      ...(chargeId ? { chargeId } : {}),
      amountMinor: refund.amountMinor,
      ...(refund.reasonType === 'ExcessPayment' ? { reason: 'duplicate' as const } : {}),
      metadata: {
        refundId: refund._id.toHexString(),
        orderId: refund.orderId.toHexString(),
        paymentAttemptId: refund.paymentAttemptId.toHexString(),
        reasonType: refund.reasonType,
        providerOperationVersion: String(refund.providerOperationVersion),
      },
      idempotencyKey: refund.providerIdempotencyKey,
    });

    await attachStripeRefundIdAtomic({
      refundId: refund._id,
      stripeRefundId: stripeRefund.id,
    });

    await applyVerifiedStripeRefundState({
      refund: { ...refund, stripeRefundId: stripeRefund.id },
      verifiedRefund: stripeRefund,
      correlationId: params.correlationId,
      now,
    });
  } catch (error: unknown) {
    if (error instanceof StripeGatewayError) {
      if (error.retryable) {
        // Retry with the exact same `refund.providerIdempotencyKey`
        throw new WorkExecutionError(error.message, error.code, true);
      }
      await markRefundFailedWithoutStripeId({
        refund,
        failureCode: error.code,
        failureReason: error.message,
        correlationId: params.correlationId,
        now,
      });
      return;
    }
    throw error;
  }
}

export async function runRefundReconcileJob(params: {
  refundId: string;
  stripeRefundId?: string;
  gateway: StripePaymentTransport;
  correlationId: CorrelationId;
  now?: Date;
}): Promise<void> {
  const now = params.now ?? new Date();
  const refund = await findRefundByIdLean(params.refundId);
  if (!refund || refund.status === 'Refunded') {
    return;
  }

  const targetRefundId = params.stripeRefundId ?? refund.stripeRefundId;
  if (!targetRefundId) {
    await runRefundSubmitJob({
      refundId: refund._id.toHexString(),
      providerOperationVersion: refund.providerOperationVersion,
      gateway: params.gateway,
      correlationId: params.correlationId,
      now,
    });
    return;
  }

  try {
    const retrieved = await params.gateway.retrieveRefund(targetRefundId);
    await applyVerifiedStripeRefundState({
      refund,
      verifiedRefund: retrieved,
      correlationId: params.correlationId,
      now,
    });
  } catch (error: unknown) {
    if (error instanceof StripeGatewayError) {
      if (error.retryable) {
        throw new WorkExecutionError(error.message, error.code, true);
      }
      await markRefundFailedWithoutStripeId({
        refund,
        failureCode: error.code,
        failureReason: error.message,
        correlationId: params.correlationId,
        now,
      });
      return;
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Stripe Webhook Ingestion (API-040) & Async Inbox Processor
// ---------------------------------------------------------------------------

export interface IngestStripeWebhookResult {
  ack: StripeWebhookAckDto;
  deduplicated: boolean;
  webhookEventId: string;
}

export async function ingestStripeWebhookService(params: {
  rawBody: Uint8Array | string;
  signatureHeader: string;
  gateway: StripePaymentTransport;
  now?: Date;
}): Promise<IngestStripeWebhookResult> {
  const now = params.now ?? new Date();
  if (!params.gateway.isWebhookConfigured()) {
    throw new PaymentsDomainError({
      httpStatus: 503,
      code: 'PROVIDER_NOT_READY',
      message: 'Stripe webhook signing secret is not configured.',
    });
  }

  if (!params.signatureHeader || params.signatureHeader.trim().length === 0) {
    throw new PaymentsDomainError({
      httpStatus: 400,
      code: 'INVALID_SIGNATURE',
      message: 'Missing Stripe-Signature header.',
    });
  }

  let verified;
  try {
    verified = params.gateway.verifyWebhookEvent(params.rawBody, params.signatureHeader);
  } catch (error: unknown) {
    if (error instanceof StripeGatewayError) {
      if (error.code === 'PROVIDER_NOT_READY') {
        throw new PaymentsDomainError({
          httpStatus: 503,
          code: 'PROVIDER_NOT_READY',
          message: error.message,
        });
      }
      throw new PaymentsDomainError({
        httpStatus: 400,
        code: 'INVALID_SIGNATURE',
        message: error.message,
      });
    }
    throw new PaymentsDomainError({
      httpStatus: 400,
      code: 'INVALID_SIGNATURE',
      message: 'Stripe webhook signature verification failed.',
    });
  }

  const safePayload: Record<string, unknown> = {
    eventType: verified.type,
    apiVersion: verified.apiVersion,
    objectType: verified.objectType,
    objectId: verified.objectId,
    sessionId: verified.sessionId,
    paymentIntentId: verified.paymentIntentId,
    chargeId: verified.chargeId,
    refundId: verified.refundId,
    orderId: verified.orderId,
    paymentAttemptId: verified.paymentAttemptId,
    refundMetaId: verified.refundMetaId,
    amountMinor: verified.amountMinor,
    currency: verified.currency,
    paymentStatus: verified.paymentStatus,
    status: verified.status,
    failureReason: verified.failureReason,
  };

  try {
    const inboxRes = await insertVerifiedWebhookEventInbox({
      provider: 'stripe',
      providerEventId: verified.id,
      eventType: verified.type,
      objectId: verified.objectId,
      payloadDigest: verified.payloadDigest,
      orderId: parseOptionalObjectId(verified.orderId),
      paymentAttemptId: parseOptionalObjectId(verified.paymentAttemptId),
      refundId: parseOptionalObjectId(verified.refundMetaId),
      safePayload,
      now,
    });

    return {
      ack: StripeWebhookAckDtoSchema.parse({ received: true }),
      deduplicated: !inboxRes.created,
      webhookEventId: inboxRes.record._id.toHexString(),
    };
  } catch {
    throw new PaymentsDomainError({
      httpStatus: 503,
      code: 'INBOX_UNAVAILABLE',
      message: 'Unable to persist verified Stripe webhook event.',
    });
  }
}

function readSafeString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export async function processWebhookEventRecord(params: {
  eventRecord: WebhookEventRecord;
  gateway: StripePaymentTransport;
  correlationId: CorrelationId;
  now?: Date;
}): Promise<void> {
  const now = params.now ?? new Date();
  const payload = params.eventRecord.safePayload ?? {};
  const eventType = params.eventRecord.eventType;

  const paymentAttemptId =
    params.eventRecord.paymentAttemptId?.toHexString() ??
    readSafeString(payload, 'paymentAttemptId');
  const sessionId = readSafeString(payload, 'sessionId');
  const paymentIntentId = readSafeString(payload, 'paymentIntentId');
  const chargeId = readSafeString(payload, 'chargeId');
  const stripeRefundId = readSafeString(payload, 'refundId');
  const refundMetaId =
    params.eventRecord.refundId?.toHexString() ?? readSafeString(payload, 'refundMetaId');

  try {
    if (
      eventType === 'checkout.session.completed' ||
      eventType === 'checkout.session.async_payment_succeeded'
    ) {
      await verifyAndSettleStripeAttempt({
        ...(paymentAttemptId ? { paymentAttemptId } : {}),
        ...(sessionId ? { stripeSessionId: sessionId } : {}),
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
        gateway: params.gateway,
        source: 'webhook',
        correlationId: params.correlationId,
        now,
      });
      return;
    }

    if (eventType === 'checkout.session.async_payment_failed') {
      await verifyAndSettleStripeAttempt({
        ...(paymentAttemptId ? { paymentAttemptId } : {}),
        ...(sessionId ? { stripeSessionId: sessionId } : {}),
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
        gateway: params.gateway,
        source: 'webhook',
        markFailedOnUnpaidCanceled: true,
        correlationId: params.correlationId,
        now,
      });
      return;
    }

    if (eventType === 'checkout.session.expired') {
      await verifyAndSettleStripeAttempt({
        ...(paymentAttemptId ? { paymentAttemptId } : {}),
        ...(sessionId ? { stripeSessionId: sessionId } : {}),
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
        gateway: params.gateway,
        source: 'webhook',
        correlationId: params.correlationId,
        now,
      });
      return;
    }

    if (eventType === 'payment_intent.succeeded') {
      await verifyAndSettleStripeAttempt({
        ...(paymentAttemptId ? { paymentAttemptId } : {}),
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
        ...(chargeId ? { stripeChargeId: chargeId } : {}),
        gateway: params.gateway,
        source: 'webhook',
        correlationId: params.correlationId,
        now,
      });
      return;
    }

    if (eventType === 'payment_intent.payment_failed' || eventType === 'payment_intent.canceled') {
      await verifyAndSettleStripeAttempt({
        ...(paymentAttemptId ? { paymentAttemptId } : {}),
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
        gateway: params.gateway,
        source: 'webhook',
        markFailedOnUnpaidCanceled: true,
        correlationId: params.correlationId,
        now,
      });
      return;
    }

    if (
      eventType === 'refund.created' ||
      eventType === 'refund.updated' ||
      eventType === 'refund.failed' ||
      eventType === 'charge.refund.updated'
    ) {
      let refund: RefundRecord | null = null;
      if (refundMetaId && ObjectIdSchema.safeParse(refundMetaId).success) {
        refund = await findRefundByIdLean(refundMetaId);
      }
      if (!refund && stripeRefundId) {
        refund = await findRefundByStripeRefundIdLean(stripeRefundId);
      }
      if (!refund && paymentAttemptId && ObjectIdSchema.safeParse(paymentAttemptId).success) {
        refund = await findRefundByPaymentAttemptIdLean(paymentAttemptId);
      }
      if (!refund) {
        return;
      }

      const targetStripeRefundId = stripeRefundId ?? refund.stripeRefundId;
      if (!targetStripeRefundId) {
        return;
      }
      const retrieved = await params.gateway.retrieveRefund(targetStripeRefundId);
      await applyVerifiedStripeRefundState({
        refund,
        verifiedRefund: retrieved,
        correlationId: params.correlationId,
        now,
      });
      return;
    }
  } catch (error: unknown) {
    if (error instanceof StripeGatewayError) {
      throw new WorkExecutionError(error.message, error.code, error.retryable);
    }
    throw error;
  }
}

export async function processNextWebhookEvent(options: {
  gateway: StripePaymentTransport;
  nowFn?: () => Date;
  leaseDurationMs?: number;
  correlationId?: CorrelationId;
}): Promise<{
  processed: boolean;
  outcome?: 'Completed' | 'Retry' | 'DeadLetter' | 'StaleLease';
  id?: string;
}> {
  const nowFn = options.nowFn ?? (() => new Date());
  const leaseDurationMs = options.leaseDurationMs ?? DEFAULT_WORK_LEASE_CONFIG.leaseDurationMs;
  const claimNow = nowFn();

  const claimed = await claimNextDueWebhookEvent({
    now: claimNow,
    leaseDurationMs,
  });

  if (!claimed || !claimed.leaseToken) {
    return { processed: false };
  }

  const leaseToken = claimed.leaseToken;
  const correlationId = options.correlationId ?? `webhook-${claimed._id.toHexString()}`;

  try {
    await renewWebhookEventLease({
      id: claimed._id,
      leaseToken,
      now: nowFn(),
      leaseDurationMs,
    });

    const renewalContext = {
      renewLease: async () =>
        renewWebhookEventLease({
          id: claimed._id,
          leaseToken,
          now: nowFn(),
          leaseDurationMs,
        }),
    };
    const renewalIntervalMs = Math.max(100, Math.floor(leaseDurationMs / 3));

    await withPeriodicLeaseRenewal(renewalContext, renewalIntervalMs, () =>
      processWebhookEventRecord({
        eventRecord: claimed,
        gateway: options.gateway,
        correlationId,
        now: nowFn(),
      }),
    );

    const completed = await completeLeasedWebhookEvent({
      id: claimed._id,
      leaseToken,
      now: nowFn(),
    });

    const outcome = completed ? 'Completed' : 'StaleLease';
    sharedOperationalMetrics.recordWorkerOutcome('webhook', outcome);
    return {
      processed: true,
      outcome,
      id: claimed._id.toHexString(),
    };
  } catch (error: unknown) {
    const safeErrorCode =
      error instanceof WorkExecutionError
        ? error.safeErrorCode
        : error instanceof StripeGatewayError
          ? error.code
          : 'WEBHOOK_PROCESS_FAILED';
    const retryable =
      error instanceof WorkExecutionError
        ? error.retryable
        : error instanceof StripeGatewayError
          ? error.retryable
          : true;

    const failed = await failLeasedWebhookEvent({
      id: claimed._id,
      leaseToken,
      errorCode: safeErrorCode,
      retryable,
      now: nowFn(),
    });

    const outcome = failed.updated ? (failed.nextStatus ?? 'Retry') : 'StaleLease';
    sharedOperationalMetrics.recordWorkerOutcome('webhook', outcome);
    return {
      processed: true,
      outcome,
      id: claimed._id.toHexString(),
    };
  }
}

export async function runWebhookLeaseRecoverySweep(options?: {
  now?: Date;
  limit?: number;
  retryImmediately?: boolean;
}) {
  const report = await recoverExpiredWebhookLeases(options);
  sharedOperationalMetrics.recordLeaseRecoveries(
    report.recoveredToRetry + report.movedToDeadLetter,
  );
  return report;
}

// ---------------------------------------------------------------------------
// Customer Payment Status & Retry (API-038, API-039)
// ---------------------------------------------------------------------------

/**
 * API-038 GET /api/orders/:id/payment
 * Customer-scoped current payment, attempt history, and associated refund records.
 */
export async function getOrderPaymentStatusService(
  customerId: string,
  rawOrderId: string,
  options: { now?: Date } = {},
): Promise<OrderPaymentStateDto> {
  const now = options.now ?? new Date();
  const user = await assertActiveCustomerForPayments(customerId);
  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new PaymentsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const order = await findOrderByIdForCustomerLean(parsedOrderId.data, user._id);
  if (!order) {
    throw new PaymentsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const [reservation, attempts, refunds] = await Promise.all([
    findInventoryReservationByOrderId(order._id),
    findPaymentAttemptsByOrderId(order._id),
    findRefundsByOrderId(order._id),
  ]);

  const canRetry =
    order.paymentMethod === 'stripe' &&
    order.orderStatus === 'Pending' &&
    order.paymentStatus !== 'Paid' &&
    reservation !== null &&
    reservation.status === 'Active' &&
    order.reservationExpiresAt.getTime() >= now.getTime();

  const attemptDtos = attempts.map((attempt) =>
    toPaymentViewDto(attempt, {
      includeCheckoutUrl: true,
      orderNumber: order.orderNumber,
      orderReservationExpiresAt: order.reservationExpiresAt,
      now,
    }),
  );

  const refundDtos = refunds.map((refund) =>
    toRefundViewDto(refund, { orderNumber: order.orderNumber }),
  );

  const currentAttempt =
    attempts.find((attempt) => attempt._id.equals(order.paymentAttemptId)) ?? attempts[0] ?? null;
  const activeCheckoutUrl =
    canRetry &&
    currentAttempt &&
    (currentAttempt.status === 'Pending' || currentAttempt.status === 'Processing')
      ? (currentAttempt.checkoutUrl ?? null)
      : null;

  return OrderPaymentStateDtoSchema.parse({
    orderId: order._id.toHexString(),
    orderNumber: order.orderNumber,
    orderStatus: order.orderStatus,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    amountMinor: order.pricing.totalMinor,
    primaryAttemptId: order.primaryPaymentAttemptId
      ? order.primaryPaymentAttemptId.toHexString()
      : null,
    attempts: attemptDtos,
    refunds: refundDtos,
    canRetry,
    checkoutUrl: activeCheckoutUrl,
    reservationExpiresAt: order.reservationExpiresAt.toISOString(),
    orderVersion: order.version,
  });
}

/**
 * API-039 POST /api/orders/:id/retry-payment (202 Accepted)
 * Creates a fresh Stripe payment attempt on an unpaid Pending order within its existing reservation
 * window, supersedes open attempts, best-effort expires the previous Checkout session, and
 * initiates a new Checkout session.
 */
export async function retryOrderPaymentService(
  customerId: string,
  rawOrderId: string,
  rawInput: RetryOrderPaymentInput,
  ctx: PaymentCommandContext,
): Promise<{ result: RetryOrderPaymentResultDto; replayed: boolean }> {
  const keyCheck = IdempotencyKeySchema.safeParse(ctx.idempotencyKey?.trim() ?? '');
  if (!keyCheck.success) {
    throw buildMissingOrInvalidKeyError('payment retry');
  }
  const idempotencyKey = keyCheck.data;

  const user = await assertActiveCustomerForPayments(customerId);
  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new PaymentsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const orderIdHex = parsedOrderId.data;
  const input = RetryOrderPaymentInputSchema.parse(rawInput);
  const retryRequestHash = await computeRetryPaymentPayloadHash(orderIdHex, input);
  const now = ctx.now ?? new Date();

  const existingOrder = await findOrderByIdForCustomerLean(orderIdHex, user._id);
  if (!existingOrder) {
    throw new PaymentsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  // Idempotency replay check before state/version guards
  const replayedAttempt = await findPaymentAttemptByOrderAndIdempotencyKey(
    existingOrder._id,
    idempotencyKey,
  );
  if (replayedAttempt) {
    if (replayedAttempt.retryRequestHash !== retryRequestHash) {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'This Idempotency-Key was already used for a different retry-payment request.',
      });
    }

    const dto = toPaymentViewDto(replayedAttempt, {
      includeCheckoutUrl: true,
      orderNumber: existingOrder.orderNumber,
      orderReservationExpiresAt: existingOrder.reservationExpiresAt,
      now,
    });

    return {
      result: RetryOrderPaymentResultDtoSchema.parse({
        order: toOrderSummaryDto(existingOrder),
        payment: dto,
        checkoutUrl: dto.checkoutUrl,
      }),
      replayed: true,
    };
  }

  if (existingOrder.paymentMethod !== 'stripe') {
    throw new PaymentsDomainError({
      httpStatus: 409,
      code: 'PAYMENT_NOT_STRIPE',
      message: 'Payment retries are only supported for Stripe orders.',
    });
  }

  if (existingOrder.orderStatus !== 'Pending' || existingOrder.paymentStatus === 'Paid') {
    const expiredOrCancelled = existingOrder.orderStatus === 'Cancelled';
    throw new PaymentsDomainError({
      httpStatus: 409,
      code: expiredOrCancelled ? 'RESERVATION_EXPIRED' : 'PAYMENT_RETRY_NOT_ALLOWED',
      message: expiredOrCancelled
        ? 'This order reservation expired or was cancelled and can no longer be paid.'
        : 'This order is already paid or no longer awaiting payment.',
    });
  }

  if (now.getTime() > existingOrder.reservationExpiresAt.getTime()) {
    throw new PaymentsDomainError({
      httpStatus: 409,
      code: 'RESERVATION_EXPIRED',
      message: 'Stock reservation window expired before payment retry.',
    });
  }

  if (!ctx.gateway.isApiConfigured()) {
    throw new PaymentsDomainError({
      httpStatus: 503,
      code: 'PROVIDER_NOT_READY',
      message: 'Stripe API credentials are not configured on the server.',
    });
  }

  // Outside transaction: inspect open Stripe attempts to catch an already-completed Checkout
  // before issuing a duplicate attempt, and best-effort expire older open sessions.
  const currentAttempts = await findPaymentAttemptsByOrderId(existingOrder._id);
  for (const prevAttempt of currentAttempts) {
    if (prevAttempt.status === 'Pending' || prevAttempt.status === 'Processing') {
      if (prevAttempt.stripeSessionId || prevAttempt.stripePaymentIntentId) {
        const check = await verifyAndSettleStripeAttempt({
          paymentAttemptId: prevAttempt._id,
          gateway: ctx.gateway,
          source: 'retry_precheck',
          correlationId: ctx.correlationId,
          now,
        }).catch(() => null);

        if (check && (check.outcome === 'Confirmed' || check.outcome === 'AlreadyPaid')) {
          throw new PaymentsDomainError({
            httpStatus: 409,
            code: 'PAYMENT_RETRY_NOT_ALLOWED',
            message: 'A prior Stripe payment already completed and confirmed this order.',
          });
        }

        if (prevAttempt.stripeSessionId) {
          await ctx.gateway
            .expireCheckoutSession(prevAttempt.stripeSessionId)
            .catch(() => undefined);
        }
      }
    }
  }

  let createdAttempt: PaymentAttemptRecord | undefined;
  let updatedOrder: OrderRecord | undefined;

  await withTransaction(async (session) => {
    const replayTx = await findPaymentAttemptByOrderAndIdempotencyKey(
      existingOrder._id,
      idempotencyKey,
      session,
    );
    if (replayTx) {
      if (replayTx.retryRequestHash !== retryRequestHash) {
        throw new PaymentsDomainError({
          httpStatus: 409,
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'This Idempotency-Key was already used for a different retry-payment request.',
        });
      }
      const latestOrd = await findOrderByIdLean(existingOrder._id, session);
      createdAttempt = replayTx;
      updatedOrder = latestOrd ?? existingOrder;
      return;
    }

    const [txOrder, txReservation, txAttempts] = await Promise.all([
      findOrderByIdForCustomerLean(existingOrder._id, user._id, session),
      findInventoryReservationByOrderId(existingOrder._id, session),
      findPaymentAttemptsByOrderId(existingOrder._id, session),
    ]);

    if (!txOrder) {
      throw new PaymentsDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Order not found.',
      });
    }

    if (txOrder.paymentMethod !== 'stripe') {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'PAYMENT_NOT_STRIPE',
        message: 'Payment retries are only supported for Stripe orders.',
      });
    }

    if (txOrder.orderStatus !== 'Pending' || txOrder.paymentStatus === 'Paid') {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code:
          txOrder.orderStatus === 'Cancelled' ? 'RESERVATION_EXPIRED' : 'PAYMENT_RETRY_NOT_ALLOWED',
        message: 'This order can no longer start another payment attempt.',
      });
    }

    if (
      !txReservation ||
      txReservation.status !== 'Active' ||
      txOrder.reservationExpiresAt.getTime() < now.getTime()
    ) {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'RESERVATION_EXPIRED',
        message: 'Stock reservation has expired.',
      });
    }

    if (txOrder.version !== input.expectedVersion) {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        currentVersion: txOrder.version,
        message: `Order version changed concurrently (current version ${txOrder.version}). Refresh payment status before retrying.`,
        details: [
          {
            field: 'expectedVersion',
            code: 'VERSION_CONFLICT',
            message: `Expected version ${input.expectedVersion}, current version is ${txOrder.version}.`,
          },
        ],
      });
    }

    const nextAttemptNumber =
      txAttempts.reduce((max, row) => Math.max(max, row.attemptNumber ?? 1), 0) + 1;

    await supersedeOpenPaymentAttemptsForOrderAtomic({
      orderId: txOrder._id,
      now,
      session,
    });

    const newAttemptId = new Types.ObjectId();
    const providerIdempotencyKey = `stripe-session:${txOrder._id.toHexString()}:a${nextAttemptNumber}:${newAttemptId.toHexString()}`;

    createdAttempt = await createPaymentAttemptDocument(
      {
        _id: newAttemptId,
        orderId: txOrder._id,
        customerId: user._id,
        attemptNumber: nextAttemptNumber,
        isPrimary: false,
        provider: 'stripe',
        method: 'stripe',
        status: 'Pending',
        amountMinor: txOrder.pricing.totalMinor,
        currency: txOrder.currency,
        idempotencyKey,
        retryRequestHash,
        providerIdempotencyKey,
        checkoutUrl: null,
        expiresAt: txOrder.reservationExpiresAt,
        sessionExpiresAt: txOrder.reservationExpiresAt,
      },
      session,
    );

    const orderAfterUpdate = await updateOrderForPaymentRetryAtomic({
      orderId: txOrder._id,
      expectedVersion: input.expectedVersion,
      newPaymentAttemptId: createdAttempt._id,
      now,
      session,
    });

    if (!orderAfterUpdate) {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: 'Order state or version changed concurrently.',
      });
    }
    updatedOrder = orderAfterUpdate;

    await enqueueOperationJob(
      {
        jobType: 'PaymentSessionCreate',
        operationKey: `payment-session-create:${createdAttempt._id.toHexString()}`,
        aggregateType: 'PaymentAttempt',
        aggregateId: createdAttempt._id.toHexString(),
        payload: {
          orderId: txOrder._id.toHexString(),
          paymentAttemptId: createdAttempt._id.toHexString(),
          providerIdempotencyKey,
        },
      },
      session,
    );

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: user._id.toHexString(),
        action: 'order.payment_retry_started',
        entityType: 'Order',
        entityId: txOrder._id.toHexString(),
        before: {
          paymentAttemptId: txOrder.paymentAttemptId.toHexString(),
          paymentStatus: txOrder.paymentStatus,
          version: txOrder.version,
        },
        after: {
          paymentAttemptId: createdAttempt._id.toHexString(),
          attemptNumber: nextAttemptNumber,
          version: updatedOrder.version,
        },
        reason: 'Customer initiated a new Stripe Checkout payment attempt.',
        correlationId: ctx.correlationId,
        operationKey: `audit-pay-retry:${createdAttempt._id.toHexString()}`,
        occurredAt: now,
      },
      session,
    );

    await enqueueEventOutbox(
      {
        eventId: `order-pay-retry:${createdAttempt._id.toHexString()}`,
        eventType: 'orders.payment_retry_started',
        aggregateType: 'Order',
        aggregateId: txOrder._id.toHexString(),
        aggregateVersion: updatedOrder.version,
        audience: {
          kind: 'user',
          userIds: [user._id.toHexString()],
        },
        payload: {
          orderId: txOrder._id.toHexString(),
          orderNumber: txOrder.orderNumber,
          paymentAttemptId: createdAttempt._id.toHexString(),
          attemptNumber: nextAttemptNumber,
        },
      },
      session,
    );
  });

  if (!createdAttempt || !updatedOrder) {
    throw new Error('Retry payment transaction failed to create attempt.');
  }

  // Check if replay happened inside tx race
  const replayedInsideTx =
    createdAttempt.idempotencyKey === idempotencyKey &&
    createdAttempt.createdAt.getTime() < now.getTime() - 500;
  if (!createdAttempt.checkoutUrl) {
    await createStripeCheckoutSessionForAttempt({
      paymentAttemptId: createdAttempt._id,
      appOrigin: ctx.appOrigin,
      gateway: ctx.gateway,
      now,
    }).catch(() => undefined);
  }

  const latestAttempt = (await findPaymentAttemptByIdLean(createdAttempt._id)) ?? createdAttempt;
  const paymentDto = toPaymentViewDto(latestAttempt, {
    includeCheckoutUrl: true,
    orderNumber: updatedOrder.orderNumber,
    orderReservationExpiresAt: updatedOrder.reservationExpiresAt,
    now,
  });

  return {
    result: RetryOrderPaymentResultDtoSchema.parse({
      order: toOrderSummaryDto(updatedOrder),
      payment: paymentDto,
      checkoutUrl: paymentDto.checkoutUrl,
    }),
    replayed: replayedInsideTx,
  };
}

// ---------------------------------------------------------------------------
// Admin Payment & Refund Operations (API-070, API-071, API-072, API-073)
// ---------------------------------------------------------------------------

/**
 * API-070 GET /api/admin/payments
 * Admin operational view across PaymentAttempts (`checkoutUrl` ALWAYS null).
 */
export async function listAdminPaymentsService(
  adminId: string,
  rawQuery: Record<string, unknown>,
): Promise<{ items: PaymentViewDto[]; meta: PaginationMeta }> {
  await assertActiveAdminForPayments(adminId);

  const parsed = AdminPaymentsQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throw new PaymentsDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: 'Payment filter parameters are invalid.',
      details: parsed.error.issues.slice(0, 10).map((issue) => ({
        ...(issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
        code: 'FILTER_INVALID',
        message: issue.message,
      })),
    });
  }

  const query = parsed.data;
  const { timeZone } = await resolveStoreDisplayConfig();

  let startUtc: Date | undefined;
  let endUtc: Date | undefined;
  try {
    const range = convertCalendarDateRangeToUtcBounds(query.from, query.to, timeZone);
    startUtc = range.startUtc;
    endUtc = range.endUtc;
  } catch (error: unknown) {
    throw new PaymentsDomainError({
      httpStatus: 400,
      code: 'DATE_RANGE_INVALID',
      message: error instanceof Error ? error.message : 'Date range is invalid.',
    });
  }

  const filterDigest = computePaymentFilterDigest({
    scope: 'admin-payments',
    orderId: query.orderId ?? '',
    status: query.status ?? '',
    method: query.method ?? '',
    from: query.from ?? '',
    to: query.to ?? '',
    limit: query.limit,
  });

  const cursor = query.cursor ? decodePaymentCursor(query.cursor, filterDigest) : undefined;

  const result = await listAdminPayments({
    ...(query.orderId ? { orderId: new Types.ObjectId(query.orderId) } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.method ? { method: query.method } : {}),
    ...(startUtc ? { startUtc } : {}),
    ...(endUtc ? { endUtc } : {}),
    limit: query.limit,
    ...(cursor ? { cursor } : {}),
  });

  const ordersMap = await findOrdersMapByIds(result.items.map((row) => row.orderId));
  const last = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && last
      ? encodePaymentCursor({ createdAt: last.createdAt, id: last._id }, filterDigest)
      : null;

  return {
    items: result.items.map((attempt) => {
      const order = ordersMap.get(attempt.orderId.toHexString());
      return toPaymentViewDto(attempt, {
        includeCheckoutUrl: false,
        ...(order ? { orderNumber: order.orderNumber } : {}),
      });
    }),
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

/**
 * API-071 GET /api/admin/refunds
 * Admin operational view across Refunds.
 */
export async function listAdminRefundsService(
  adminId: string,
  rawQuery: Record<string, unknown>,
): Promise<{ items: RefundViewDto[]; meta: PaginationMeta }> {
  await assertActiveAdminForPayments(adminId);

  const parsed = AdminRefundsQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throw new PaymentsDomainError({
      httpStatus: 400,
      code: 'FILTER_INVALID',
      message: 'Refund filter parameters are invalid.',
      details: parsed.error.issues.slice(0, 10).map((issue) => ({
        ...(issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
        code: 'FILTER_INVALID',
        message: issue.message,
      })),
    });
  }

  const query = parsed.data;
  const { timeZone } = await resolveStoreDisplayConfig();

  let startUtc: Date | undefined;
  let endUtc: Date | undefined;
  try {
    const range = convertCalendarDateRangeToUtcBounds(query.from, query.to, timeZone);
    startUtc = range.startUtc;
    endUtc = range.endUtc;
  } catch (error: unknown) {
    throw new PaymentsDomainError({
      httpStatus: 400,
      code: 'DATE_RANGE_INVALID',
      message: error instanceof Error ? error.message : 'Date range is invalid.',
    });
  }

  const filterDigest = computePaymentFilterDigest({
    scope: 'admin-refunds',
    orderId: query.orderId ?? '',
    status: query.status ?? '',
    reasonType: query.reasonType ?? '',
    from: query.from ?? '',
    to: query.to ?? '',
    limit: query.limit,
  });

  const cursor = query.cursor ? decodePaymentCursor(query.cursor, filterDigest) : undefined;

  const result = await listAdminRefunds({
    ...(query.orderId ? { orderId: new Types.ObjectId(query.orderId) } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.reasonType ? { reasonType: query.reasonType } : {}),
    ...(startUtc ? { startUtc } : {}),
    ...(endUtc ? { endUtc } : {}),
    limit: query.limit,
    ...(cursor ? { cursor } : {}),
  });

  const ordersMap = await findOrdersMapByIds(result.items.map((row) => row.orderId));
  const last = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && last
      ? encodePaymentCursor({ createdAt: last.createdAt, id: last._id }, filterDigest)
      : null;

  return {
    items: result.items.map((refund) => {
      const order = ordersMap.get(refund.orderId.toHexString());
      return toRefundViewDto(refund, order ? { orderNumber: order.orderNumber } : {});
    }),
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

/**
 * API-072 POST /api/admin/refunds/:id/retry (202 Accepted)
 * Archives prior provider attempt, increments `providerOperationVersion` and `providerIdempotencyKey`,
 * resets `RefundFailed` -> `RefundPending`, and enqueues a new `RefundSubmit` job.
 */
export async function retryAdminRefundService(
  adminId: string,
  rawRefundId: string,
  rawInput: AdminRefundRetryInput,
  ctx: AdminPaymentCommandContext,
): Promise<{ result: AdminRefundRetryResultDto; replayed: boolean }> {
  const keyCheck = IdempotencyKeySchema.safeParse(ctx.idempotencyKey?.trim() ?? '');
  if (!keyCheck.success) {
    throw buildMissingOrInvalidKeyError('refund retry');
  }
  const idempotencyKey = keyCheck.data;

  const parsedRefundId = ObjectIdSchema.safeParse(rawRefundId);
  if (!parsedRefundId.success) {
    throw new PaymentsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Refund record not found.',
    });
  }

  const refundIdHex = parsedRefundId.data;
  const input = AdminRefundRetryInputSchema.parse(rawInput);
  const requestHash = await computeAdminRefundRetryPayloadHash(refundIdHex, input);
  const now = ctx.now ?? new Date();

  let output: { result: AdminRefundRetryResultDto; replayed: boolean } | undefined;

  await withTransaction(async (session) => {
    const admin = await assertActiveAdminForPayments(adminId, session);
    const auditOperationKey = `refund-retry:${refundIdHex}:${shortStableDigest(`${admin._id.toHexString()}:${idempotencyKey}`)}`;

    const existingReplay = await findAuditLogByOperationKey(auditOperationKey, session);
    if (existingReplay) {
      const storedHash =
        existingReplay.after && typeof existingReplay.after.requestHash === 'string'
          ? existingReplay.after.requestHash
          : null;
      const storedJobId =
        existingReplay.after && typeof existingReplay.after.jobId === 'string'
          ? existingReplay.after.jobId
          : null;
      if (!storedHash || storedHash !== requestHash || !storedJobId) {
        throw new PaymentsDomainError({
          httpStatus: 409,
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'This Idempotency-Key was already used with a different refund retry payload.',
        });
      }

      const currentRefund = await findRefundByIdLean(refundIdHex, session);
      if (!currentRefund) {
        throw new PaymentsDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Refund record not found.',
        });
      }

      const order = await findOrderByIdLean(currentRefund.orderId, session);
      output = {
        result: AdminRefundRetryResultDtoSchema.parse({
          refund: toRefundViewDto(currentRefund, order ? { orderNumber: order.orderNumber } : {}),
          jobId: storedJobId,
        }),
        replayed: true,
      };
      return;
    }

    const existingRefund = await findRefundByIdLean(refundIdHex, session);
    if (!existingRefund) {
      throw new PaymentsDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Refund record not found.',
      });
    }

    if (existingRefund.status !== 'RefundFailed') {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'REFUND_NOT_RETRYABLE',
        message: `Refund in status "${existingRefund.status}" cannot be retried.`,
      });
    }

    if (existingRefund.version !== input.expectedVersion) {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        currentVersion: existingRefund.version,
        message: `Refund record changed concurrently (current version ${existingRefund.version}). Reload before retrying.`,
        details: [
          {
            field: 'expectedVersion',
            code: 'VERSION_CONFLICT',
            message: `Expected version ${input.expectedVersion}, current version is ${existingRefund.version}.`,
          },
        ],
      });
    }

    const nextVersion = existingRefund.providerOperationVersion + 1;
    const nextProviderIdempotencyKey = `refund:${existingRefund._id.toHexString()}:v${nextVersion}`;

    const updatedRefund = await retryFailedRefundWithVersionAtomic({
      refundId: existingRefund._id,
      expectedVersion: input.expectedVersion,
      priorOperation: {
        providerOperationVersion: existingRefund.providerOperationVersion,
        providerIdempotencyKey: existingRefund.providerIdempotencyKey,
        stripeRefundId: existingRefund.stripeRefundId,
        failureCode: existingRefund.failureCode,
        failureReason: existingRefund.failureReason,
        failedAt: existingRefund.failedAt ?? now,
        initiatedBy: existingRefund.initiatedBy,
      },
      nextProviderOperationVersion: nextVersion,
      nextProviderIdempotencyKey,
      adminId: admin._id,
      session,
    });

    if (!updatedRefund) {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        message: 'Refund state or version changed concurrently.',
      });
    }

    await syncOrderPaymentStatusForRefundAtomic({
      orderId: updatedRefund.orderId,
      paymentAttemptId: updatedRefund.paymentAttemptId,
      targetPaymentStatus: 'RefundPending',
      session,
    });

    const jobRes = await enqueueOperationJob(
      {
        jobType: 'RefundSubmit',
        operationKey: `refund-submit:${updatedRefund._id.toHexString()}:v${nextVersion}`,
        aggregateType: 'Refund',
        aggregateId: updatedRefund._id.toHexString(),
        payload: {
          refundId: updatedRefund._id.toHexString(),
          orderId: updatedRefund.orderId.toHexString(),
          paymentAttemptId: updatedRefund.paymentAttemptId.toHexString(),
          providerIdempotencyKey: nextProviderIdempotencyKey,
          providerOperationVersion: nextVersion,
        },
      },
      session,
    );

    const jobIdHex = jobRes.job._id.toHexString();

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: admin._id.toHexString(),
        action: 'refund.retry_queued',
        entityType: 'Refund',
        entityId: updatedRefund._id.toHexString(),
        before: {
          status: existingRefund.status,
          providerOperationVersion: existingRefund.providerOperationVersion,
          version: existingRefund.version,
        },
        after: {
          requestHash,
          jobId: jobIdHex,
          status: updatedRefund.status,
          providerOperationVersion: updatedRefund.providerOperationVersion,
          version: updatedRefund.version,
        },
        reason: input.reason,
        correlationId: ctx.correlationId,
        operationKey: auditOperationKey,
        occurredAt: now,
      },
      session,
    );

    await enqueueEventOutbox(
      {
        eventId: `refund-retry:${updatedRefund._id.toHexString()}:v${updatedRefund.version}`,
        eventType: 'refunds.retry_queued',
        aggregateType: 'Refund',
        aggregateId: updatedRefund._id.toHexString(),
        aggregateVersion: updatedRefund.version,
        audience: {
          kind: 'role',
          role: 'admin',
        },
        payload: {
          refundId: updatedRefund._id.toHexString(),
          orderId: updatedRefund.orderId.toHexString(),
          providerOperationVersion: updatedRefund.providerOperationVersion,
          status: updatedRefund.status,
          jobId: jobIdHex,
        },
      },
      session,
    );

    const order = await findOrderByIdLean(updatedRefund.orderId, session);
    output = {
      result: AdminRefundRetryResultDtoSchema.parse({
        refund: toRefundViewDto(updatedRefund, order ? { orderNumber: order.orderNumber } : {}),
        jobId: jobIdHex,
      }),
      replayed: false,
    };
  });

  if (!output) {
    throw new Error('Admin refund retry transaction produced no result.');
  }
  return output;
}

/**
 * API-073 POST /api/admin/payments/:id/reconcile (202 Accepted)
 * Validates version and enqueues an authoritative Stripe `PaymentReconcile` OperationJob.
 */
export async function reconcileAdminPaymentService(
  adminId: string,
  rawPaymentAttemptId: string,
  rawInput: AdminPaymentReconcileInput,
  ctx: AdminPaymentCommandContext,
): Promise<{ result: AdminPaymentReconcileResultDto; replayed: boolean }> {
  const keyCheck = IdempotencyKeySchema.safeParse(ctx.idempotencyKey?.trim() ?? '');
  if (!keyCheck.success) {
    throw buildMissingOrInvalidKeyError('payment reconciliation');
  }
  const idempotencyKey = keyCheck.data;

  const parsedAttemptId = ObjectIdSchema.safeParse(rawPaymentAttemptId);
  if (!parsedAttemptId.success) {
    throw new PaymentsDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Payment attempt not found.',
    });
  }

  const attemptIdHex = parsedAttemptId.data;
  const input = AdminPaymentReconcileInputSchema.parse(rawInput);
  const requestHash = await computeAdminPaymentReconcilePayloadHash(attemptIdHex, input);
  const now = ctx.now ?? new Date();

  let output: { result: AdminPaymentReconcileResultDto; replayed: boolean } | undefined;

  await withTransaction(async (session) => {
    const admin = await assertActiveAdminForPayments(adminId, session);
    const keyDigest = shortStableDigest(`${admin._id.toHexString()}:${idempotencyKey}`);
    const auditOperationKey = `pay-reconcile:${attemptIdHex}:${keyDigest}`;

    const existingReplay = await findAuditLogByOperationKey(auditOperationKey, session);
    if (existingReplay) {
      const storedHash =
        existingReplay.after && typeof existingReplay.after.requestHash === 'string'
          ? existingReplay.after.requestHash
          : null;
      const storedJobId =
        existingReplay.after && typeof existingReplay.after.jobId === 'string'
          ? existingReplay.after.jobId
          : null;
      if (!storedHash || storedHash !== requestHash || !storedJobId) {
        throw new PaymentsDomainError({
          httpStatus: 409,
          code: 'IDEMPOTENCY_CONFLICT',
          message:
            'This Idempotency-Key was already used with a different payment reconciliation payload.',
        });
      }

      const attempt = await findPaymentAttemptByIdLean(attemptIdHex, session);
      if (!attempt) {
        throw new PaymentsDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Payment attempt not found.',
        });
      }
      const order = await findOrderByIdLean(attempt.orderId, session);
      output = {
        result: AdminPaymentReconcileResultDtoSchema.parse({
          payment: toPaymentViewDto(attempt, {
            includeCheckoutUrl: false,
            ...(order ? { orderNumber: order.orderNumber } : {}),
          }),
          jobId: storedJobId,
        }),
        replayed: true,
      };
      return;
    }

    const attempt = await findPaymentAttemptByIdLean(attemptIdHex, session);
    if (!attempt) {
      throw new PaymentsDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Payment attempt not found.',
      });
    }

    if (attempt.method !== 'stripe') {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'PAYMENT_NOT_STRIPE',
        message: 'Only Stripe payment attempts can be reconciled with an external provider.',
      });
    }

    if (!attempt.stripeSessionId && !attempt.stripePaymentIntentId) {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'PAYMENT_NOT_RECONCILABLE',
        message:
          'This payment attempt does not yet have a Stripe Checkout session or PaymentIntent ID to reconcile.',
      });
    }

    if (attempt.version !== input.expectedVersion) {
      throw new PaymentsDomainError({
        httpStatus: 409,
        code: 'VERSION_CONFLICT',
        currentVersion: attempt.version,
        message: `Payment attempt changed concurrently (current version ${attempt.version}). Refresh before reconciling.`,
        details: [
          {
            field: 'expectedVersion',
            code: 'VERSION_CONFLICT',
            message: `Expected version ${input.expectedVersion}, current version is ${attempt.version}.`,
          },
        ],
      });
    }

    const jobRes = await enqueueOperationJob(
      {
        jobType: 'PaymentReconcile',
        operationKey: `pay-reconcile-job:${attempt._id.toHexString()}:${keyDigest}`,
        aggregateType: 'PaymentAttempt',
        aggregateId: attempt._id.toHexString(),
        payload: {
          orderId: attempt.orderId.toHexString(),
          paymentAttemptId: attempt._id.toHexString(),
          ...(attempt.stripeSessionId ? { stripeSessionId: attempt.stripeSessionId } : {}),
          ...(attempt.stripePaymentIntentId
            ? { stripePaymentIntentId: attempt.stripePaymentIntentId }
            : {}),
        },
      },
      session,
    );

    const jobIdHex = jobRes.job._id.toHexString();

    await appendAuditLog(
      {
        actorType: 'User',
        actorId: admin._id.toHexString(),
        action: 'payment.reconcile_queued',
        entityType: 'PaymentAttempt',
        entityId: attempt._id.toHexString(),
        after: {
          requestHash,
          jobId: jobIdHex,
          orderId: attempt.orderId.toHexString(),
          status: attempt.status,
          version: attempt.version,
        },
        reason: input.reason,
        correlationId: ctx.correlationId,
        operationKey: auditOperationKey,
        occurredAt: now,
      },
      session,
    );

    const order = await findOrderByIdLean(attempt.orderId, session);
    output = {
      result: AdminPaymentReconcileResultDtoSchema.parse({
        payment: toPaymentViewDto(attempt, {
          includeCheckoutUrl: false,
          ...(order ? { orderNumber: order.orderNumber } : {}),
        }),
        jobId: jobIdHex,
      }),
      replayed: false,
    };
  });

  if (!output) {
    throw new Error('Admin payment reconcile transaction produced no result.');
  }
  return output;
}
