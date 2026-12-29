import crypto from 'node:crypto';
import { Types } from 'mongoose';
import {
  DEFAULT_BACKOFF_CONFIG,
  hasForbiddenOperatorKey,
  hasForbiddenSensitiveField,
  type AttemptStatus,
  type BackoffConfig,
  type PaymentMethod,
  type PaymentStatus,
  type RefundReasonType,
  type RefundStatus,
} from '@quickcart/contracts';
import { computeBoundedBackoffDelayMs, sanitizeSafeErrorCode } from '../backoff.js';
import {
  InventoryReservationModel,
  type InventoryReservationAttrs,
} from '../models/InventoryReservationModel.js';
import { OrderModel } from '../models/OrderModel.js';
import { PaymentAttemptModel } from '../models/PaymentAttemptModel.js';
import {
  RefundModel,
  type PriorRefundOperationRecord,
  type RefundAttrs,
} from '../models/RefundModel.js';
import { WebhookEventModel, type WebhookEventAttrs } from '../models/WebhookEventModel.js';
import { isMongoDuplicateKeyError, type PersistenceSession } from '../transactions.js';
import type { OrderRecord, PaymentAttemptRecord } from './orders.js';

export type RefundRecord = RefundAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type WebhookEventRecord = WebhookEventAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export interface PaymentCursorPosition {
  createdAtMs: number;
  id: Types.ObjectId;
}

export interface ListAdminPaymentsInput {
  orderId?: Types.ObjectId;
  status?: AttemptStatus;
  method?: PaymentMethod;
  startUtc?: Date;
  endUtc?: Date;
  limit: number;
  cursor?: PaymentCursorPosition;
}

export interface ListAdminPaymentsResult {
  items: PaymentAttemptRecord[];
  hasMore: boolean;
}

export interface ListAdminRefundsInput {
  orderId?: Types.ObjectId;
  status?: RefundStatus;
  reasonType?: RefundReasonType;
  startUtc?: Date;
  endUtc?: Date;
  limit: number;
  cursor?: PaymentCursorPosition;
}

export interface ListAdminRefundsResult {
  items: RefundRecord[];
  hasMore: boolean;
}

export async function findOrdersMapByIds(
  orderIds: readonly Types.ObjectId[],
): Promise<Map<string, OrderRecord>> {
  const uniqueIds = Array.from(new Set(orderIds.map((id) => id.toHexString()))).map(
    (hex) => new Types.ObjectId(hex),
  );
  if (uniqueIds.length === 0) {
    return new Map();
  }
  const rows = await OrderModel.find({ _id: { $in: uniqueIds } })
    .lean<OrderRecord[]>()
    .exec();
  const map = new Map<string, OrderRecord>();
  for (const row of rows) {
    map.set(row._id.toHexString(), row);
  }
  return map;
}

export async function findPaymentAttemptByIdLean(
  attemptId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<PaymentAttemptRecord | null> {
  const id = typeof attemptId === 'string' ? new Types.ObjectId(attemptId) : attemptId;
  return PaymentAttemptModel.findById(id, null, session ? { session } : undefined)
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function findPaymentAttemptsByOrderId(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<PaymentAttemptRecord[]> {
  const id = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return PaymentAttemptModel.find({ orderId: id }, null, session ? { session } : undefined)
    .sort({ attemptNumber: -1, createdAt: -1, _id: -1 })
    .lean<PaymentAttemptRecord[]>()
    .exec();
}

export async function findPrimaryPaidAttemptForOrder(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<PaymentAttemptRecord | null> {
  const id = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return PaymentAttemptModel.findOne(
    { orderId: id, isPrimary: true },
    null,
    session ? { session } : undefined,
  )
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function findPaymentAttemptByOrderAndIdempotencyKey(
  orderId: string | Types.ObjectId,
  idempotencyKey: string,
  session?: PersistenceSession,
): Promise<PaymentAttemptRecord | null> {
  const id = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return PaymentAttemptModel.findOne(
    { orderId: id, idempotencyKey },
    null,
    session ? { session } : undefined,
  )
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function findPaymentAttemptByStripeSessionId(
  stripeSessionId: string,
  session?: PersistenceSession,
): Promise<PaymentAttemptRecord | null> {
  return PaymentAttemptModel.findOne({ stripeSessionId }, null, session ? { session } : undefined)
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function findPaymentAttemptByStripePaymentIntentId(
  stripePaymentIntentId: string,
  session?: PersistenceSession,
): Promise<PaymentAttemptRecord | null> {
  return PaymentAttemptModel.findOne(
    { stripePaymentIntentId },
    null,
    session ? { session } : undefined,
  )
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function findPaymentAttemptByStripeChargeId(
  stripeChargeId: string,
  session?: PersistenceSession,
): Promise<PaymentAttemptRecord | null> {
  return PaymentAttemptModel.findOne({ stripeChargeId }, null, session ? { session } : undefined)
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function listAdminPayments(
  input: ListAdminPaymentsInput,
): Promise<ListAdminPaymentsResult> {
  const clauses: Array<Record<string, unknown>> = [];

  if (input.orderId) {
    clauses.push({ orderId: input.orderId });
  }
  if (input.status) {
    clauses.push({ status: input.status });
  }
  if (input.method) {
    clauses.push({ method: input.method });
  }
  if (input.startUtc || input.endUtc) {
    const range: Record<string, Date> = {};
    if (input.startUtc) {
      range.$gte = input.startUtc;
    }
    if (input.endUtc) {
      range.$lt = input.endUtc;
    }
    clauses.push({ createdAt: range });
  }
  if (input.cursor) {
    const cursorDate = new Date(input.cursor.createdAtMs);
    clauses.push({
      $or: [
        { createdAt: { $lt: cursorDate } },
        { createdAt: cursorDate, _id: { $lt: input.cursor.id } },
      ],
    });
  }

  const filter = clauses.length === 0 ? {} : clauses.length === 1 ? clauses[0]! : { $and: clauses };
  const rows = await PaymentAttemptModel.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(input.limit + 1)
    .lean<PaymentAttemptRecord[]>()
    .exec();

  const hasMore = rows.length > input.limit;
  return {
    items: hasMore ? rows.slice(0, input.limit) : rows,
    hasMore,
  };
}

/**
 * Conditionally attaches a freshly created Stripe Checkout Session to a non-terminal attempt.
 * Protects against overwriting an already paid/superseded/expired attempt.
 */
export async function attachStripeCheckoutSessionAtomic(input: {
  paymentAttemptId: Types.ObjectId;
  stripeSessionId: string;
  stripePaymentIntentId?: string | null;
  checkoutUrl: string | null;
  sessionExpiresAt: Date | null;
}): Promise<PaymentAttemptRecord | null> {
  return PaymentAttemptModel.findOneAndUpdate(
    {
      _id: input.paymentAttemptId,
      method: 'stripe',
      status: { $in: ['Pending', 'Processing'] },
      $or: [{ stripeSessionId: null }, { stripeSessionId: input.stripeSessionId }],
    },
    {
      $set: {
        stripeSessionId: input.stripeSessionId,
        ...(input.stripePaymentIntentId
          ? { stripePaymentIntentId: input.stripePaymentIntentId }
          : {}),
        checkoutUrl: input.checkoutUrl,
        ...(input.sessionExpiresAt ? { sessionExpiresAt: input.sessionExpiresAt } : {}),
        providerReference: input.stripeSessionId,
      },
      $inc: { version: 1 },
    },
    {
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function markStripeAttemptTerminalFailureAtomic(input: {
  paymentAttemptId: Types.ObjectId;
  nextStatus: 'Failed' | 'Expired';
  failureCode: string | null;
  failureReason: string | null;
  stripeSessionId?: string | null;
  stripePaymentIntentId?: string | null;
  stripeChargeId?: string | null;
  settledAmountMinor?: number | null;
  now: Date;
  session?: PersistenceSession;
}): Promise<PaymentAttemptRecord | null> {
  const setFields: Record<string, unknown> = {
    status: input.nextStatus,
    checkoutUrl: null,
    failureCode: input.failureCode,
    failureReason: input.failureReason,
    ...(input.nextStatus === 'Failed' ? { failedAt: input.now } : { expiredAt: input.now }),
  };

  if (input.stripeSessionId) {
    setFields.stripeSessionId = input.stripeSessionId;
    setFields.providerReference = input.stripeSessionId;
  }
  if (input.stripePaymentIntentId) {
    setFields.stripePaymentIntentId = input.stripePaymentIntentId;
  }
  if (input.stripeChargeId) {
    setFields.stripeChargeId = input.stripeChargeId;
  }
  if (input.settledAmountMinor !== undefined && input.settledAmountMinor !== null) {
    setFields.settledAmountMinor = input.settledAmountMinor;
  }

  return PaymentAttemptModel.findOneAndUpdate(
    {
      _id: input.paymentAttemptId,
      status: { $in: ['Pending', 'Processing'] },
    },
    {
      $set: setFields,
      $inc: { version: 1 },
    },
    {
      ...(input.session ? { session: input.session } : {}),
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function markStripeAttemptProcessingAtomic(input: {
  paymentAttemptId: Types.ObjectId;
  stripeSessionId?: string | null;
  stripePaymentIntentId?: string | null;
  session?: PersistenceSession;
}): Promise<PaymentAttemptRecord | null> {
  return PaymentAttemptModel.findOneAndUpdate(
    {
      _id: input.paymentAttemptId,
      status: 'Pending',
    },
    {
      $set: {
        status: 'Processing',
        ...(input.stripeSessionId ? { stripeSessionId: input.stripeSessionId } : {}),
        ...(input.stripePaymentIntentId
          ? { stripePaymentIntentId: input.stripePaymentIntentId }
          : {}),
      },
      $inc: { version: 1 },
    },
    {
      ...(input.session ? { session: input.session } : {}),
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function supersedeOpenPaymentAttemptsForOrderAtomic(input: {
  orderId: Types.ObjectId;
  excludeAttemptId?: Types.ObjectId;
  now: Date;
  session: PersistenceSession;
}): Promise<number> {
  const filter: Record<string, unknown> = {
    orderId: input.orderId,
    status: { $in: ['Pending', 'Processing'] },
  };
  if (input.excludeAttemptId) {
    filter._id = { $ne: input.excludeAttemptId };
  }

  const res = await PaymentAttemptModel.updateMany(
    filter,
    {
      $set: {
        status: 'Superseded',
        supersededAt: input.now,
        checkoutUrl: null,
      },
      $inc: { version: 1 },
    },
    { session: input.session },
  ).exec();
  return res.modifiedCount;
}

export async function markPaymentAttemptPaidAtomic(input: {
  paymentAttemptId: Types.ObjectId;
  isPrimary: boolean;
  settledAmountMinor: number;
  stripeSessionId?: string | null;
  stripePaymentIntentId?: string | null;
  stripeChargeId?: string | null;
  now: Date;
  session: PersistenceSession;
}): Promise<PaymentAttemptRecord | null> {
  const setFields: Record<string, unknown> = {
    status: 'Paid',
    isPrimary: input.isPrimary,
    settledAmountMinor: input.settledAmountMinor,
    paidAt: input.now,
    settledAt: input.now,
    checkoutUrl: null,
  };
  if (input.stripeSessionId) {
    setFields.stripeSessionId = input.stripeSessionId;
    setFields.providerReference = input.stripeSessionId;
  }
  if (input.stripePaymentIntentId) {
    setFields.stripePaymentIntentId = input.stripePaymentIntentId;
  }
  if (input.stripeChargeId) {
    setFields.stripeChargeId = input.stripeChargeId;
  }

  return PaymentAttemptModel.findOneAndUpdate(
    {
      _id: input.paymentAttemptId,
      status: { $ne: 'Paid' },
    },
    {
      $set: setFields,
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function settleCodPaymentAttemptOnDeliveryAtomic(input: {
  paymentAttemptId: Types.ObjectId;
  orderId: Types.ObjectId;
  settledAmountMinor: number;
  courierId: Types.ObjectId;
  now: Date;
  session: PersistenceSession;
}): Promise<PaymentAttemptRecord | null> {
  return PaymentAttemptModel.findOneAndUpdate(
    {
      _id: input.paymentAttemptId,
      orderId: input.orderId,
      method: 'cod',
      status: { $ne: 'Paid' },
    },
    {
      $set: {
        status: 'Paid',
        isPrimary: true,
        settledAmountMinor: input.settledAmountMinor,
        collectedBy: input.courierId,
        collectionConfirmedAt: input.now,
        paidAt: input.now,
        settledAt: input.now,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function commitActiveReservationAtomic(
  reservationId: Types.ObjectId,
  now: Date,
  session: PersistenceSession,
): Promise<
  (InventoryReservationAttrs & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date }) | null
> {
  return InventoryReservationModel.findOneAndUpdate(
    {
      _id: reservationId,
      status: 'Active',
      expiresAt: { $gte: now },
    },
    {
      $set: {
        status: 'Committed',
        committedAt: now,
      },
      $inc: { version: 1 },
    },
    {
      session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<InventoryReservationAttrs & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date }>()
    .exec();
}

export async function confirmOrderWithPrimaryPaymentAtomic(input: {
  orderId: Types.ObjectId;
  paymentAttemptId: Types.ObjectId;
  now: Date;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: 'Pending',
      paymentStatus: { $in: ['Pending', 'Processing', 'Failed'] },
    },
    {
      $set: {
        orderStatus: 'Confirmed',
        paymentStatus: 'Paid',
        paymentAttemptId: input.paymentAttemptId,
        primaryPaymentAttemptId: input.paymentAttemptId,
        confirmedAt: input.now,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<OrderRecord>()
    .exec();
}

export async function updateOrderForPaymentRetryAtomic(input: {
  orderId: Types.ObjectId;
  expectedVersion: number;
  newPaymentAttemptId: Types.ObjectId;
  now: Date;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      version: input.expectedVersion,
      paymentMethod: 'stripe',
      orderStatus: 'Pending',
      paymentStatus: { $in: ['Pending', 'Processing', 'Failed'] },
      reservationExpiresAt: { $gte: input.now },
    },
    {
      $set: {
        paymentAttemptId: input.newPaymentAttemptId,
        paymentStatus: 'Pending',
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<OrderRecord>()
    .exec();
}

export async function syncOrderPaymentStatusForRefundAtomic(input: {
  orderId: Types.ObjectId;
  paymentAttemptId?: Types.ObjectId;
  targetPaymentStatus: Extract<PaymentStatus, 'RefundPending' | 'Refunded' | 'RefundFailed'>;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  const orBranches: Array<Record<string, unknown>> = [
    { primaryPaymentAttemptId: null },
    input.paymentAttemptId
      ? { orderStatus: 'Cancelled', primaryPaymentAttemptId: input.paymentAttemptId }
      : { orderStatus: 'Cancelled' },
  ];

  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      $or: orBranches,
    },
    {
      $set: {
        paymentStatus: input.targetPaymentStatus,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<OrderRecord>()
    .exec();
}

export async function markOrderPaymentStatusFailedAtomic(input: {
  orderId: Types.ObjectId;
  paymentAttemptId: Types.ObjectId;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: 'Pending',
      paymentMethod: 'stripe',
      paymentAttemptId: input.paymentAttemptId,
      primaryPaymentAttemptId: null,
      paymentStatus: { $in: ['Pending', 'Processing'] },
    },
    {
      $set: {
        paymentStatus: 'Failed',
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<OrderRecord>()
    .exec();
}

// ---------------------------------------------------------------------------
// Refunds Repository (DSS §§13, 23)
// ---------------------------------------------------------------------------

export async function findRefundByIdLean(
  refundId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<RefundRecord | null> {
  const id = typeof refundId === 'string' ? new Types.ObjectId(refundId) : refundId;
  return RefundModel.findById(id, null, session ? { session } : undefined)
    .lean<RefundRecord>()
    .exec();
}

export async function findRefundByPaymentAttemptIdLean(
  paymentAttemptId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<RefundRecord | null> {
  const id =
    typeof paymentAttemptId === 'string' ? new Types.ObjectId(paymentAttemptId) : paymentAttemptId;
  return RefundModel.findOne({ paymentAttemptId: id }, null, session ? { session } : undefined)
    .lean<RefundRecord>()
    .exec();
}

export async function findRefundByStripeRefundIdLean(
  stripeRefundId: string,
  session?: PersistenceSession,
): Promise<RefundRecord | null> {
  return RefundModel.findOne({ stripeRefundId }, null, session ? { session } : undefined)
    .lean<RefundRecord>()
    .exec();
}

export async function findRefundsByOrderId(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<RefundRecord[]> {
  const id = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return RefundModel.find({ orderId: id }, null, session ? { session } : undefined)
    .sort({ createdAt: -1, _id: -1 })
    .lean<RefundRecord[]>()
    .exec();
}

export async function upsertFullRefundObligationAtomic(
  input: {
    orderId: Types.ObjectId;
    paymentAttemptId: Types.ObjectId;
    customerId: Types.ObjectId;
    reasonType: RefundReasonType;
    reason: string;
    amountMinor: number;
    currency: string;
    initiatedBy: Types.ObjectId | null;
  },
  session: PersistenceSession,
): Promise<{ created: boolean; record: RefundRecord }> {
  const existing = await findRefundByPaymentAttemptIdLean(input.paymentAttemptId, session);
  if (existing) {
    return { created: false, record: existing };
  }

  const refundId = new Types.ObjectId();
  const providerIdempotencyKey = `refund:${refundId.toHexString()}:v1`;

  try {
    const [created] = await RefundModel.create(
      [
        {
          _id: refundId,
          orderId: input.orderId,
          paymentAttemptId: input.paymentAttemptId,
          customerId: input.customerId,
          provider: 'stripe',
          reasonType: input.reasonType,
          reason: input.reason.trim(),
          status: 'RefundPending',
          amountMinor: input.amountMinor,
          currency: input.currency,
          stripeRefundId: null,
          providerOperationVersion: 1,
          providerIdempotencyKey,
          priorProviderOperations: [],
          failureCode: null,
          failureReason: null,
          refundedAt: null,
          failedAt: null,
          initiatedBy: input.initiatedBy,
          version: 0,
        },
      ],
      { session },
    );
    if (!created) {
      throw new Error('Failed to create Refund record.');
    }
    return { created: true, record: created.toObject() as RefundRecord };
  } catch (error: unknown) {
    if (!isMongoDuplicateKeyError(error)) {
      throw error;
    }
    const raced = await findRefundByPaymentAttemptIdLean(input.paymentAttemptId, session);
    if (!raced) {
      throw error;
    }
    return { created: false, record: raced };
  }
}

export async function attachStripeRefundIdAtomic(input: {
  refundId: Types.ObjectId;
  stripeRefundId: string;
  session?: PersistenceSession;
}): Promise<RefundRecord | null> {
  return RefundModel.findOneAndUpdate(
    {
      _id: input.refundId,
      $or: [{ stripeRefundId: null }, { stripeRefundId: input.stripeRefundId }],
    },
    {
      $set: {
        stripeRefundId: input.stripeRefundId,
      },
      $inc: { version: 1 },
    },
    {
      ...(input.session ? { session: input.session } : {}),
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<RefundRecord>()
    .exec();
}

export async function markRefundSucceededAtomic(input: {
  refundId: Types.ObjectId;
  stripeRefundId: string;
  now: Date;
  session: PersistenceSession;
}): Promise<RefundRecord | null> {
  return RefundModel.findOneAndUpdate(
    {
      _id: input.refundId,
      status: { $ne: 'Refunded' },
    },
    {
      $set: {
        status: 'Refunded',
        stripeRefundId: input.stripeRefundId,
        refundedAt: input.now,
        failureCode: null,
        failureReason: null,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<RefundRecord>()
    .exec();
}

export async function markRefundFailedAtomic(input: {
  refundId: Types.ObjectId;
  stripeRefundId?: string | null;
  failureCode: string;
  failureReason: string;
  now: Date;
  session: PersistenceSession;
}): Promise<RefundRecord | null> {
  return RefundModel.findOneAndUpdate(
    {
      _id: input.refundId,
      status: { $in: ['RefundPending', 'RefundFailed'] },
    },
    {
      $set: {
        status: 'RefundFailed',
        ...(input.stripeRefundId !== undefined ? { stripeRefundId: input.stripeRefundId } : {}),
        failureCode: sanitizeSafeErrorCode(input.failureCode),
        failureReason: input.failureReason.trim().slice(0, 300),
        failedAt: input.now,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<RefundRecord>()
    .exec();
}

export async function retryFailedRefundWithVersionAtomic(input: {
  refundId: Types.ObjectId;
  expectedVersion: number;
  priorOperation: PriorRefundOperationRecord;
  nextProviderOperationVersion: number;
  nextProviderIdempotencyKey: string;
  adminId: Types.ObjectId;
  session: PersistenceSession;
}): Promise<RefundRecord | null> {
  return RefundModel.findOneAndUpdate(
    {
      _id: input.refundId,
      version: input.expectedVersion,
      status: 'RefundFailed',
    },
    {
      $push: {
        priorProviderOperations: {
          $each: [input.priorOperation],
          $slice: -25,
        },
      },
      $set: {
        status: 'RefundPending',
        stripeRefundId: null,
        providerOperationVersion: input.nextProviderOperationVersion,
        providerIdempotencyKey: input.nextProviderIdempotencyKey,
        failureCode: null,
        failureReason: null,
        failedAt: null,
        initiatedBy: input.adminId,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<RefundRecord>()
    .exec();
}

export async function listAdminRefunds(
  input: ListAdminRefundsInput,
): Promise<ListAdminRefundsResult> {
  const clauses: Array<Record<string, unknown>> = [];

  if (input.orderId) {
    clauses.push({ orderId: input.orderId });
  }
  if (input.status) {
    clauses.push({ status: input.status });
  }
  if (input.reasonType) {
    clauses.push({ reasonType: input.reasonType });
  }
  if (input.startUtc || input.endUtc) {
    const range: Record<string, Date> = {};
    if (input.startUtc) {
      range.$gte = input.startUtc;
    }
    if (input.endUtc) {
      range.$lt = input.endUtc;
    }
    clauses.push({ createdAt: range });
  }
  if (input.cursor) {
    const cursorDate = new Date(input.cursor.createdAtMs);
    clauses.push({
      $or: [
        { createdAt: { $lt: cursorDate } },
        { createdAt: cursorDate, _id: { $lt: input.cursor.id } },
      ],
    });
  }

  const filter = clauses.length === 0 ? {} : clauses.length === 1 ? clauses[0]! : { $and: clauses };
  const rows = await RefundModel.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(input.limit + 1)
    .lean<RefundRecord[]>()
    .exec();

  const hasMore = rows.length > input.limit;
  return {
    items: hasMore ? rows.slice(0, input.limit) : rows,
    hasMore,
  };
}

// ---------------------------------------------------------------------------
// WebhookEvent Inbox Repository (DSS §§13, 20)
// ---------------------------------------------------------------------------

export async function insertVerifiedWebhookEventInbox(input: {
  provider: 'stripe';
  providerEventId: string;
  eventType: string;
  objectId: string | null;
  payloadDigest: string;
  orderId: Types.ObjectId | null;
  paymentAttemptId: Types.ObjectId | null;
  refundId: Types.ObjectId | null;
  safePayload: Record<string, unknown>;
  now: Date;
}): Promise<{ created: boolean; record: WebhookEventRecord }> {
  if (hasForbiddenOperatorKey(input.safePayload) || hasForbiddenSensitiveField(input.safePayload)) {
    throw new Error('Webhook safePayload rejected because it contains disallowed keys.');
  }

  try {
    const [created] = await WebhookEventModel.create([
      {
        provider: input.provider,
        providerEventId: input.providerEventId,
        eventType: input.eventType,
        objectId: input.objectId,
        payloadDigest: input.payloadDigest,
        orderId: input.orderId,
        paymentAttemptId: input.paymentAttemptId,
        refundId: input.refundId,
        safePayload: input.safePayload,
        status: 'Pending',
        attemptCount: 0,
        maxAttempts: 5,
        nextAttemptAt: input.now,
        leaseUntil: null,
        leaseToken: null,
        processedAt: null,
        receivedAt: input.now,
        purgeAt: null,
        version: 0,
      },
    ]);
    if (!created) {
      throw new Error('Failed to create WebhookEvent inbox document.');
    }
    return {
      created: true,
      record: created.toObject() as WebhookEventRecord,
    };
  } catch (error: unknown) {
    if (!isMongoDuplicateKeyError(error)) {
      throw error;
    }
    const existing = await WebhookEventModel.findOne({
      provider: input.provider,
      providerEventId: input.providerEventId,
    })
      .lean<WebhookEventRecord>()
      .exec();
    if (!existing) {
      throw error;
    }
    return {
      created: false,
      record: existing,
    };
  }
}

export async function findWebhookEventByIdLean(
  id: string | Types.ObjectId,
): Promise<WebhookEventRecord | null> {
  const objId = typeof id === 'string' ? new Types.ObjectId(id) : id;
  return WebhookEventModel.findById(objId).lean<WebhookEventRecord>().exec();
}

export async function claimNextDueWebhookEvent(
  options: {
    now?: Date;
    leaseDurationMs?: number;
    leaseToken?: string;
  } = {},
): Promise<WebhookEventRecord | null> {
  const now = options.now ?? new Date();
  const leaseDurationMs = Math.max(500, options.leaseDurationMs ?? 30_000);
  const leaseToken = options.leaseToken ?? crypto.randomBytes(16).toString('hex');
  const leaseUntil = new Date(now.getTime() + leaseDurationMs);

  return WebhookEventModel.findOneAndUpdate(
    {
      status: { $in: ['Pending', 'Retry'] },
      nextAttemptAt: { $lte: now },
    },
    {
      $set: {
        status: 'Processing',
        leaseToken,
        leaseUntil,
      },
      $inc: {
        attemptCount: 1,
        version: 1,
      },
    },
    {
      sort: { nextAttemptAt: 1, _id: 1 },
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<WebhookEventRecord>()
    .exec();
}

export async function renewWebhookEventLease(options: {
  id: Types.ObjectId;
  leaseToken: string;
  now?: Date;
  leaseDurationMs?: number;
}): Promise<boolean> {
  const now = options.now ?? new Date();
  const leaseDurationMs = Math.max(500, options.leaseDurationMs ?? 30_000);
  const res = await WebhookEventModel.updateOne(
    {
      _id: options.id,
      status: 'Processing',
      leaseToken: options.leaseToken,
    },
    {
      $set: {
        leaseUntil: new Date(now.getTime() + leaseDurationMs),
      },
      $inc: { version: 1 },
    },
  ).exec();
  return res.modifiedCount === 1;
}

export async function completeLeasedWebhookEvent(options: {
  id: Types.ObjectId;
  leaseToken: string;
  now?: Date;
  purgeAt?: Date | null;
}): Promise<boolean> {
  const now = options.now ?? new Date();
  const updated = await WebhookEventModel.findOneAndUpdate(
    {
      _id: options.id,
      status: 'Processing',
      leaseToken: options.leaseToken,
    },
    {
      $set: {
        status: 'Completed',
        processedAt: now,
        leaseUntil: null,
        leaseToken: null,
        ...(options.purgeAt !== undefined ? { purgeAt: options.purgeAt } : {}),
      },
      $inc: { version: 1 },
    },
    { returnDocument: 'after' },
  )
    .lean<WebhookEventRecord>()
    .exec();

  return updated !== null;
}

export async function failLeasedWebhookEvent(options: {
  id: Types.ObjectId;
  leaseToken: string;
  errorCode: string;
  retryable: boolean;
  now?: Date;
  backoffConfig?: Partial<BackoffConfig>;
  jitterFn?: (maxJitterMs: number) => number;
}): Promise<{ updated: boolean; nextStatus?: 'Retry' | 'DeadLetter'; lastErrorCode: string }> {
  const now = options.now ?? new Date();
  const safeCode = sanitizeSafeErrorCode(options.errorCode);
  const current = await WebhookEventModel.findOne({
    _id: options.id,
    status: 'Processing',
    leaseToken: options.leaseToken,
  })
    .lean<WebhookEventRecord>()
    .exec();

  if (!current) {
    return { updated: false, lastErrorCode: safeCode };
  }

  const exhausted = !options.retryable || current.attemptCount >= current.maxAttempts;
  const nextStatus: 'Retry' | 'DeadLetter' = exhausted ? 'DeadLetter' : 'Retry';
  const backoffDelayMs = exhausted
    ? 0
    : computeBoundedBackoffDelayMs(
        current.attemptCount,
        { ...DEFAULT_BACKOFF_CONFIG, ...options.backoffConfig },
        options.jitterFn,
      );

  const res = await WebhookEventModel.updateOne(
    {
      _id: options.id,
      status: 'Processing',
      leaseToken: options.leaseToken,
    },
    {
      $set: {
        status: nextStatus,
        lastErrorCode: safeCode,
        leaseUntil: null,
        leaseToken: null,
        ...(nextStatus === 'Retry'
          ? { nextAttemptAt: new Date(now.getTime() + backoffDelayMs) }
          : { processedAt: now }),
      },
      $inc: { version: 1 },
    },
  ).exec();

  if (res.modifiedCount !== 1) {
    return { updated: false, lastErrorCode: safeCode };
  }
  return { updated: true, nextStatus, lastErrorCode: safeCode };
}

export async function recoverExpiredWebhookLeases(
  options: {
    now?: Date;
    limit?: number;
    retryImmediately?: boolean;
    backoffConfig?: Partial<BackoffConfig>;
    jitterFn?: (maxJitterMs: number) => number;
  } = {},
): Promise<{ scanned: number; recoveredToRetry: number; movedToDeadLetter: number }> {
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(options.limit ?? 50, 200));

  const expired = await WebhookEventModel.find({
    status: 'Processing',
    leaseUntil: { $lt: now },
  })
    .sort({ leaseUntil: 1, _id: 1 })
    .limit(limit)
    .lean<WebhookEventRecord[]>()
    .exec();

  let recoveredToRetry = 0;
  let movedToDeadLetter = 0;

  for (const row of expired) {
    const exhausted = row.attemptCount >= row.maxAttempts;
    const nextStatus: 'Retry' | 'DeadLetter' = exhausted ? 'DeadLetter' : 'Retry';
    const nextAttemptAt =
      exhausted || options.retryImmediately
        ? now
        : new Date(
            now.getTime() +
              computeBoundedBackoffDelayMs(
                row.attemptCount,
                { ...DEFAULT_BACKOFF_CONFIG, ...options.backoffConfig },
                options.jitterFn,
              ),
          );

    const res = await WebhookEventModel.updateOne(
      {
        _id: row._id,
        status: 'Processing',
        leaseToken: row.leaseToken,
        leaseUntil: { $lt: now },
      },
      {
        $set: {
          status: nextStatus,
          lastErrorCode: 'LEASE_EXPIRED',
          leaseToken: null,
          leaseUntil: null,
          nextAttemptAt,
          ...(nextStatus === 'DeadLetter' ? { processedAt: now } : {}),
        },
        $inc: { version: 1 },
      },
    ).exec();

    if (res.modifiedCount === 1) {
      if (nextStatus === 'DeadLetter') {
        movedToDeadLetter += 1;
      } else {
        recoveredToRetry += 1;
      }
    }
  }

  return {
    scanned: expired.length,
    recoveredToRetry,
    movedToDeadLetter,
  };
}
