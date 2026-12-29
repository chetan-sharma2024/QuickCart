import { Types } from 'mongoose';
import type {
  AttemptStatus,
  AuditActorType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '@quickcart/contracts';
import {
  InventoryReservationModel,
  type InventoryReservationAttrs,
  type InventoryReservationItemRecord,
} from '../models/InventoryReservationModel.js';
import {
  OrderModel,
  type OrderAttrs,
  type OrderDeliveryAddressRecord,
  type OrderGeoPointRecord,
  type OrderItemSnapshotRecord,
  type OrderPricingRecord,
  type OrderServiceabilityRecord,
} from '../models/OrderModel.js';
import {
  OrderStatusHistoryModel,
  type OrderStatusHistoryAttrs,
} from '../models/OrderStatusHistoryModel.js';
import { PaymentAttemptModel, type PaymentAttemptAttrs } from '../models/PaymentAttemptModel.js';
import { isMongoDuplicateKeyError, type PersistenceSession } from '../transactions.js';
import { escapeRegexLiteral, findUserIdsMatchingOrderSearch } from './users.js';

export type OrderRecord = OrderAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type OrderStatusHistoryRecord = OrderStatusHistoryAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type InventoryReservationRecord = InventoryReservationAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentAttemptRecord = PaymentAttemptAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export interface OrderCursorPosition {
  createdAtMs: number;
  id: Types.ObjectId;
}

export interface ListCustomerOrdersInput {
  customerId: Types.ObjectId;
  orderStatus?: OrderStatus;
  paymentStatus?: PaymentStatus;
  startUtc?: Date;
  endUtc?: Date;
  limit: number;
  cursor?: OrderCursorPosition;
}

export interface ListCustomerOrdersResult {
  items: OrderRecord[];
  hasMore: boolean;
}

export async function findOrderByCustomerAndIdempotencyKey(
  customerId: Types.ObjectId,
  idempotencyKey: string,
  session?: PersistenceSession,
): Promise<OrderRecord | null> {
  return OrderModel.findOne({ customerId, idempotencyKey }, null, session ? { session } : undefined)
    .lean<OrderRecord>()
    .exec();
}

export async function findOrderByIdForCustomerLean(
  orderId: string | Types.ObjectId,
  customerId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<OrderRecord | null> {
  const orderObjId = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  const customerObjId =
    typeof customerId === 'string' ? new Types.ObjectId(customerId) : customerId;
  return OrderModel.findOne(
    { _id: orderObjId, customerId: customerObjId },
    null,
    session ? { session } : undefined,
  )
    .lean<OrderRecord>()
    .exec();
}

export async function findOrderByIdLean(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<OrderRecord | null> {
  const orderObjId = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return OrderModel.findById(orderObjId, null, session ? { session } : undefined)
    .lean<OrderRecord>()
    .exec();
}

export async function listCustomerOrders(
  input: ListCustomerOrdersInput,
): Promise<ListCustomerOrdersResult> {
  const clauses: Array<Record<string, unknown>> = [{ customerId: input.customerId }];

  if (input.orderStatus) {
    clauses.push({ orderStatus: input.orderStatus });
  }
  if (input.paymentStatus) {
    clauses.push({ paymentStatus: input.paymentStatus });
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

  const filter = clauses.length === 1 ? clauses[0]! : { $and: clauses };
  const rows = await OrderModel.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(input.limit + 1)
    .lean<OrderRecord[]>()
    .exec();

  const hasMore = rows.length > input.limit;
  return {
    items: hasMore ? rows.slice(0, input.limit) : rows,
    hasMore,
  };
}

export type CreateOrderResult =
  | { created: true; record: OrderRecord }
  | { created: false; reason: 'DUPLICATE_ORDER_NUMBER' | 'DUPLICATE_IDEMPOTENCY_KEY' };

function classifyOrderDuplicateKey(
  error: unknown,
): 'DUPLICATE_ORDER_NUMBER' | 'DUPLICATE_IDEMPOTENCY_KEY' | null {
  if (!isMongoDuplicateKeyError(error)) {
    return null;
  }
  const errObj = error as { keyPattern?: Record<string, unknown>; message?: string };
  const msg = typeof errObj.message === 'string' ? errObj.message : '';
  if (
    errObj.keyPattern?.orderNumber !== undefined ||
    msg.includes('orders_orderNumber_uq') ||
    msg.includes('dup key: { orderNumber')
  ) {
    return 'DUPLICATE_ORDER_NUMBER';
  }
  if (
    errObj.keyPattern?.idempotencyKey !== undefined ||
    msg.includes('orders_customer_idempotencyKey_uq') ||
    msg.includes('idempotencyKey')
  ) {
    return 'DUPLICATE_IDEMPOTENCY_KEY';
  }
  return null;
}

export async function createOrderDocument(
  input: {
    _id: Types.ObjectId;
    orderNumber: string;
    customerId: Types.ObjectId;
    idempotencyKey: string;
    payloadHash: string;
    quoteFingerprint: string;
    settingsVersion: number;
    customerName: string;
    contactPhone: string;
    orderStatus: OrderStatus;
    paymentMethod: PaymentMethod;
    paymentStatus: PaymentStatus;
    currency: string;
    timeZone: string;
    deliveryAddress: OrderDeliveryAddressRecord;
    deliveryLocation: OrderGeoPointRecord;
    serviceability: OrderServiceabilityRecord;
    items: OrderItemSnapshotRecord[];
    pricing: OrderPricingRecord;
    reservationId: Types.ObjectId;
    reservationExpiresAt: Date;
    paymentAttemptId: Types.ObjectId;
    courierPayoutMinor: number;
    placedAt: Date;
  },
  session: PersistenceSession,
): Promise<CreateOrderResult> {
  try {
    const [created] = await OrderModel.create(
      [
        {
          _id: input._id,
          orderNumber: input.orderNumber,
          customerId: input.customerId,
          idempotencyKey: input.idempotencyKey,
          payloadHash: input.payloadHash,
          quoteFingerprint: input.quoteFingerprint,
          settingsVersion: input.settingsVersion,
          customerName: input.customerName,
          contactPhone: input.contactPhone,
          orderStatus: input.orderStatus,
          paymentMethod: input.paymentMethod,
          paymentStatus: input.paymentStatus,
          currency: input.currency,
          timeZone: input.timeZone,
          deliveryAddress: input.deliveryAddress,
          deliveryLocation: input.deliveryLocation,
          serviceability: input.serviceability,
          items: input.items,
          pricing: input.pricing,
          reservationId: input.reservationId,
          reservationExpiresAt: input.reservationExpiresAt,
          paymentAttemptId: input.paymentAttemptId,
          primaryPaymentAttemptId: null,
          currentAssignmentId: null,
          deliveryPartnerId: null,
          confirmedAt: null,
          preparingAt: null,
          readyForPickupAt: null,
          assignedAt: null,
          pickedUpAt: null,
          outForDeliveryAt: null,
          deliveredAt: null,
          courierPayoutMinor: input.courierPayoutMinor,
          cancellationReason: null,
          cancelledAt: null,
          cancelledBy: null,
          placedAt: input.placedAt,
          version: 0,
        },
      ],
      { session },
    );

    if (!created) {
      throw new Error('Failed to create Order document.');
    }
    return {
      created: true,
      record: created.toObject() as OrderRecord,
    };
  } catch (error: unknown) {
    const reason = classifyOrderDuplicateKey(error);
    if (reason) {
      return { created: false, reason };
    }
    throw error;
  }
}

export async function createInventoryReservationDocument(
  input: {
    _id: Types.ObjectId;
    orderId: Types.ObjectId;
    customerId: Types.ObjectId;
    items: InventoryReservationItemRecord[];
    reservationMinutes: number;
    expiresAt: Date;
  },
  session: PersistenceSession,
): Promise<InventoryReservationRecord> {
  const [created] = await InventoryReservationModel.create(
    [
      {
        _id: input._id,
        orderId: input.orderId,
        customerId: input.customerId,
        status: 'Active',
        items: input.items,
        reservationMinutes: input.reservationMinutes,
        expiresAt: input.expiresAt,
        releasedAt: null,
        committedAt: null,
        version: 0,
      },
    ],
    { session },
  );

  if (!created) {
    throw new Error('Failed to create InventoryReservation document.');
  }
  return created.toObject() as InventoryReservationRecord;
}

export async function createPaymentAttemptDocument(
  input: {
    _id: Types.ObjectId;
    orderId: Types.ObjectId;
    customerId: Types.ObjectId;
    attemptNumber?: number;
    isPrimary?: boolean;
    provider: PaymentMethod;
    method: PaymentMethod;
    status: AttemptStatus;
    amountMinor: number;
    currency: string;
    idempotencyKey: string;
    retryRequestHash?: string | null;
    providerIdempotencyKey?: string | null;
    checkoutUrl: string | null;
    expiresAt: Date | null;
    sessionExpiresAt?: Date | null;
  },
  session: PersistenceSession,
): Promise<PaymentAttemptRecord> {
  const [created] = await PaymentAttemptModel.create(
    [
      {
        _id: input._id,
        orderId: input.orderId,
        customerId: input.customerId,
        attemptNumber: input.attemptNumber ?? 1,
        isPrimary: input.isPrimary ?? false,
        provider: input.provider,
        method: input.method,
        status: input.status,
        amountMinor: input.amountMinor,
        settledAmountMinor: null,
        currency: input.currency,
        idempotencyKey: input.idempotencyKey,
        retryRequestHash: input.retryRequestHash ?? null,
        providerIdempotencyKey: input.providerIdempotencyKey ?? null,
        stripeSessionId: null,
        stripePaymentIntentId: null,
        stripeChargeId: null,
        checkoutUrl: input.checkoutUrl,
        expiresAt: input.expiresAt,
        sessionExpiresAt: input.sessionExpiresAt ?? input.expiresAt,
        settledAt: null,
        paidAt: null,
        failedAt: null,
        expiredAt: null,
        supersededAt: null,
        failureCode: null,
        failureReason: null,
        collectedBy: null,
        collectionConfirmedAt: null,
        version: 0,
      },
    ],
    { session },
  );

  if (!created) {
    throw new Error('Failed to create PaymentAttempt document.');
  }
  return created.toObject() as PaymentAttemptRecord;
}

export async function appendOrderStatusHistory(
  input: {
    orderId: Types.ObjectId;
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    actorType: AuditActorType;
    actorId: Types.ObjectId | null;
    reason: string;
    operationKey: string;
    assignmentId?: Types.ObjectId | null;
    orderVersion?: number | null;
    occurredAt: Date;
  },
  session: PersistenceSession,
): Promise<{ created: boolean; record: OrderStatusHistoryRecord }> {
  try {
    const [created] = await OrderStatusHistoryModel.create(
      [
        {
          orderId: input.orderId,
          fromStatus: input.fromStatus,
          toStatus: input.toStatus,
          actorType: input.actorType,
          actorId: input.actorId,
          reason: input.reason.trim(),
          operationKey: input.operationKey,
          assignmentId: input.assignmentId ?? null,
          orderVersion: input.orderVersion ?? null,
          occurredAt: input.occurredAt,
        },
      ],
      { session },
    );
    if (!created) {
      throw new Error('Failed to create OrderStatusHistory document.');
    }
    return {
      created: true,
      record: created.toObject() as OrderStatusHistoryRecord,
    };
  } catch (error: unknown) {
    if (!isMongoDuplicateKeyError(error)) {
      throw error;
    }
    const existing = await OrderStatusHistoryModel.findOne(
      { operationKey: input.operationKey },
      null,
      { session },
    )
      .lean<OrderStatusHistoryRecord>()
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

export async function listOrderStatusHistoryForOrder(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<OrderStatusHistoryRecord[]> {
  const objId = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return OrderStatusHistoryModel.find({ orderId: objId }, null, session ? { session } : undefined)
    .sort({ occurredAt: 1, _id: 1 })
    .lean<OrderStatusHistoryRecord[]>()
    .exec();
}

export async function findInventoryReservationByOrderId(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<InventoryReservationRecord | null> {
  const objId = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return InventoryReservationModel.findOne(
    { orderId: objId },
    null,
    session ? { session } : undefined,
  )
    .lean<InventoryReservationRecord>()
    .exec();
}

export async function findLatestPaymentAttemptForOrder(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<PaymentAttemptRecord | null> {
  const objId = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return PaymentAttemptModel.findOne({ orderId: objId }, null, session ? { session } : undefined)
    .sort({ createdAt: -1, _id: -1 })
    .lean<PaymentAttemptRecord>()
    .exec();
}

export async function listDueActiveReservations(
  now: Date,
  limit = 50,
): Promise<InventoryReservationRecord[]> {
  const boundedLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  return InventoryReservationModel.find({
    status: 'Active',
    expiresAt: { $lte: now },
  })
    .sort({ expiresAt: 1, _id: 1 })
    .limit(boundedLimit)
    .lean<InventoryReservationRecord[]>()
    .exec();
}

export async function releaseActiveReservationAtomic(
  reservationId: Types.ObjectId,
  now: Date,
  session: PersistenceSession,
): Promise<InventoryReservationRecord | null> {
  return InventoryReservationModel.findOneAndUpdate(
    {
      _id: reservationId,
      status: 'Active',
      expiresAt: { $lte: now },
    },
    {
      $set: {
        status: 'Released',
        releasedAt: now,
      },
      $inc: {
        version: 1,
      },
    },
    {
      session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<InventoryReservationRecord>()
    .exec();
}

export async function cancelPendingOrderOnExpiryAtomic(
  orderId: Types.ObjectId,
  now: Date,
  reason: string,
  session: PersistenceSession,
): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: orderId,
      orderStatus: 'Pending',
    },
    {
      $set: {
        orderStatus: 'Cancelled',
        cancellationReason: reason.trim(),
        cancelledAt: now,
      },
      $inc: {
        version: 1,
      },
    },
    {
      session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<OrderRecord>()
    .exec();
}

export async function expirePendingPaymentAttemptAtomic(
  paymentAttemptId: Types.ObjectId,
  session: PersistenceSession,
): Promise<PaymentAttemptRecord | null> {
  return PaymentAttemptModel.findOneAndUpdate(
    {
      _id: paymentAttemptId,
      status: 'Pending',
    },
    {
      $set: {
        status: 'Expired',
      },
      $inc: {
        version: 1,
      },
    },
    {
      session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<PaymentAttemptRecord>()
    .exec();
}

// ---------------------------------------------------------------------------
// Stage 09 Admin Order Queries & Atomic Operations (DSS §§10, 11, 12)
// ---------------------------------------------------------------------------

export interface ListAdminOrdersInput {
  q?: string;
  customerId?: Types.ObjectId;
  courierId?: Types.ObjectId;
  orderStatus?: OrderStatus;
  paymentStatus?: PaymentStatus;
  startUtc?: Date;
  endUtc?: Date;
  limit: number;
  cursor?: OrderCursorPosition;
}

export interface ListAdminOrdersResult {
  items: OrderRecord[];
  hasMore: boolean;
}

export async function listAdminOrders(input: ListAdminOrdersInput): Promise<ListAdminOrdersResult> {
  const clauses: Array<Record<string, unknown>> = [];

  if (input.customerId) {
    clauses.push({ customerId: input.customerId });
  }
  if (input.courierId) {
    clauses.push({ deliveryPartnerId: input.courierId });
  }
  if (input.orderStatus) {
    clauses.push({ orderStatus: input.orderStatus });
  }
  if (input.paymentStatus) {
    clauses.push({ paymentStatus: input.paymentStatus });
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

  if (input.q && input.q.trim().length > 0) {
    const trimmed = input.q.trim();
    const escaped = escapeRegexLiteral(trimmed);
    const regex = new RegExp(escaped, 'i');
    const orderNumberPrefix = new RegExp(`^${escaped}`, 'i');
    const matchedUserIds = await findUserIdsMatchingOrderSearch(trimmed);

    const orBranches: Array<Record<string, unknown>> = [
      { orderNumber: orderNumberPrefix },
      { customerName: regex },
      { contactPhone: regex },
    ];
    if (Types.ObjectId.isValid(trimmed)) {
      orBranches.push({ _id: new Types.ObjectId(trimmed) });
    }
    if (matchedUserIds.length > 0) {
      orBranches.push({ customerId: { $in: matchedUserIds } });
    }
    clauses.push({ $or: orBranches });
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
  const rows = await OrderModel.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(input.limit + 1)
    .lean<OrderRecord[]>()
    .exec();

  const hasMore = rows.length > input.limit;
  return {
    items: hasMore ? rows.slice(0, input.limit) : rows,
    hasMore,
  };
}

export async function confirmCodOrderAtomic(input: {
  orderId: Types.ObjectId;
  expectedVersion: number;
  now: Date;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      version: input.expectedVersion,
      orderStatus: 'Pending',
      paymentMethod: 'cod',
      paymentStatus: 'Pending',
    },
    {
      $set: {
        orderStatus: 'Confirmed',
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

export async function transitionOrderPreparationStatusAtomic(input: {
  orderId: Types.ObjectId;
  expectedVersion: number;
  fromStatus: 'Confirmed' | 'Preparing';
  toStatus: 'Preparing' | 'ReadyForPickup';
  now: Date;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  const filter: Record<string, unknown> = {
    _id: input.orderId,
    version: input.expectedVersion,
    orderStatus: input.fromStatus,
  };

  if (input.fromStatus === 'Confirmed' && input.toStatus === 'Preparing') {
    filter.$or = [
      { paymentMethod: 'cod' },
      { paymentMethod: 'stripe', paymentStatus: 'Paid', primaryPaymentAttemptId: { $ne: null } },
    ];
  }

  const milestoneField = input.toStatus === 'Preparing' ? 'preparingAt' : 'readyForPickupAt';

  return OrderModel.findOneAndUpdate(
    filter,
    {
      $set: {
        orderStatus: input.toStatus,
        [milestoneField]: input.now,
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

export async function releaseActiveReservationOnCancelAtomic(input: {
  reservationId: Types.ObjectId;
  now: Date;
  releaseReason: string;
  session: PersistenceSession;
}): Promise<InventoryReservationRecord | null> {
  return InventoryReservationModel.findOneAndUpdate(
    {
      _id: input.reservationId,
      status: 'Active',
    },
    {
      $set: {
        status: 'Released',
        releasedAt: input.now,
        releaseReason: input.releaseReason.trim().slice(0, 300),
      },
      $inc: {
        version: 1,
      },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<InventoryReservationRecord>()
    .exec();
}

export async function cancelOrderAtomic(input: {
  orderId: Types.ObjectId;
  expectedVersion: number;
  allowedFromStatuses: readonly OrderStatus[];
  reason: string;
  actorId: Types.ObjectId;
  now: Date;
  targetPaymentStatus?: Extract<PaymentStatus, 'RefundPending'> | null;
  requireUnassigned?: boolean;
  clearAssignment?: boolean;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  const filter: Record<string, unknown> = {
    _id: input.orderId,
    version: input.expectedVersion,
    orderStatus: { $in: [...input.allowedFromStatuses] },
  };
  if (input.requireUnassigned) {
    filter.currentAssignmentId = null;
    filter.deliveryPartnerId = null;
  }

  const setFields: Record<string, unknown> = {
    orderStatus: 'Cancelled',
    cancellationReason: input.reason.trim().slice(0, 300),
    cancelledAt: input.now,
    cancelledBy: input.actorId,
  };
  if (input.targetPaymentStatus) {
    setFields.paymentStatus = input.targetPaymentStatus;
  }
  if (input.clearAssignment) {
    setFields.currentAssignmentId = null;
    setFields.deliveryPartnerId = null;
    setFields.assignedAt = null;
  }

  return OrderModel.findOneAndUpdate(
    filter,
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
    .lean<OrderRecord>()
    .exec();
}
