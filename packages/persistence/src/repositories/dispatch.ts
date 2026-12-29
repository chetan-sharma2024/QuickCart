import { Types } from 'mongoose';
import type {
  AdminDispatchQueue,
  AdminResolveFailureDecision,
  AssignmentStatus,
  CustodyStatus,
  FailureReasonType,
  PaymentStatus,
} from '@quickcart/contracts';
import { AssignmentDeclineModel } from '../models/AssignmentDeclineModel.js';
import {
  DeliveryAssignmentModel,
  type AssignmentLatestLocationRecord,
  type AssignmentReturnResolutionItemRecord,
  type DeliveryAssignmentAttrs,
} from '../models/DeliveryAssignmentModel.js';
import { DeliveryOtpModel, type DeliveryOtpAttrs } from '../models/DeliveryOtpModel.js';
import { OrderModel } from '../models/OrderModel.js';
import { UserModel } from '../models/UserModel.js';
import type { PersistenceSession } from '../transactions.js';
import type { OrderRecord } from './orders.js';
import type { UserRecord } from './users.js';

export type DeliveryAssignmentRecord = DeliveryAssignmentAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export interface DispatchOfferCursorPosition {
  expiresAtMs: number;
  id: Types.ObjectId;
}

export interface AdminDispatchCursorPosition {
  createdAtMs: number;
  id: Types.ObjectId;
}

export async function findDeliveryAssignmentByIdLean(
  assignmentId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<DeliveryAssignmentRecord | null> {
  const objId = typeof assignmentId === 'string' ? new Types.ObjectId(assignmentId) : assignmentId;
  return DeliveryAssignmentModel.findById(objId, null, session ? { session } : undefined)
    .lean<DeliveryAssignmentRecord>()
    .exec();
}

export async function findActiveAssignmentForOrderLean(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<DeliveryAssignmentRecord | null> {
  const objId = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return DeliveryAssignmentModel.findOne(
    { orderId: objId, isActive: true },
    null,
    session ? { session } : undefined,
  )
    .lean<DeliveryAssignmentRecord>()
    .exec();
}

export async function listAssignmentsByOrderIdLean(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<DeliveryAssignmentRecord[]> {
  const objId = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return DeliveryAssignmentModel.find({ orderId: objId }, null, session ? { session } : undefined)
    .sort({ attemptNumber: -1, _id: -1 })
    .lean<DeliveryAssignmentRecord[]>()
    .exec();
}

export async function findDeliveryAssignmentsByIdsMap(
  assignmentIds: ReadonlyArray<string | Types.ObjectId>,
  session?: PersistenceSession,
): Promise<Map<string, DeliveryAssignmentRecord>> {
  const uniqueIds: Types.ObjectId[] = [];
  const seen = new Set<string>();
  for (const rawId of assignmentIds) {
    const hex = typeof rawId === 'string' ? rawId : rawId.toHexString();
    if (!Types.ObjectId.isValid(hex) || seen.has(hex)) {
      continue;
    }
    seen.add(hex);
    uniqueIds.push(new Types.ObjectId(hex));
  }

  if (uniqueIds.length === 0) {
    return new Map();
  }

  const rows = await DeliveryAssignmentModel.find(
    { _id: { $in: uniqueIds } },
    null,
    session ? { session } : undefined,
  )
    .lean<DeliveryAssignmentRecord[]>()
    .exec();

  const map = new Map<string, DeliveryAssignmentRecord>();
  for (const row of rows) {
    map.set(row._id.toHexString(), row);
  }
  return map;
}

export async function getNextAttemptNumberForOrder(
  orderId: Types.ObjectId,
  session: PersistenceSession,
): Promise<number> {
  const latest = await DeliveryAssignmentModel.findOne(
    { orderId },
    { attemptNumber: 1 },
    { session },
  )
    .sort({ attemptNumber: -1 })
    .lean<{ attemptNumber: number }>()
    .exec();
  return latest ? latest.attemptNumber + 1 : 1;
}

export async function createDeliveryAssignmentDocument(
  input: {
    orderId: Types.ObjectId;
    attemptNumber: number;
    dispatchedBy: Types.ObjectId;
    payoutMinor: number;
    currency: string;
    broadcastedAt: Date;
    expiresAt: Date;
  },
  session: PersistenceSession,
): Promise<DeliveryAssignmentRecord> {
  const [created] = await DeliveryAssignmentModel.create(
    [
      {
        orderId: input.orderId,
        attemptNumber: input.attemptNumber,
        status: 'Open',
        isActive: true,
        assignedTo: null,
        dispatchedBy: input.dispatchedBy,
        payoutMinor: input.payoutMinor,
        currency: input.currency,
        broadcastedAt: input.broadcastedAt,
        expiresAt: input.expiresAt,
        acceptedAt: null,
        pickedUpAt: null,
        startedAt: null,
        completedAt: null,
        expiredAt: null,
        cancelledAt: null,
        failedAt: null,
        cancelledBy: null,
        custodyStatus: 'None',
        custodyResolvedAt: null,
        custodyResolvedBy: null,
        latestLocation: null,
        version: 0,
      },
    ],
    { session },
  );
  if (!created) {
    throw new Error('Failed to create DeliveryAssignment document.');
  }
  return created.toObject() as DeliveryAssignmentRecord;
}

export async function attachOpenAssignmentToOrderAtomic(input: {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  courierPayoutMinor: number;
  expectedVersion: number;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: 'ReadyForPickup',
      currentAssignmentId: null,
      deliveryPartnerId: null,
      version: input.expectedVersion,
    },
    {
      $set: {
        currentAssignmentId: input.assignmentId,
        courierPayoutMinor: input.courierPayoutMinor,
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

export async function claimOpenAssignmentAtomic(input: {
  assignmentId: Types.ObjectId;
  orderId: Types.ObjectId;
  courierId: Types.ObjectId;
  expectedVersion: number;
  now: Date;
  session: PersistenceSession;
}): Promise<DeliveryAssignmentRecord | null> {
  return DeliveryAssignmentModel.findOneAndUpdate(
    {
      _id: input.assignmentId,
      orderId: input.orderId,
      status: 'Open',
      isActive: true,
      assignedTo: null,
      expiresAt: { $gt: input.now },
      version: input.expectedVersion,
    },
    {
      $set: {
        status: 'Assigned',
        isActive: true,
        assignedTo: input.courierId,
        acceptedAt: input.now,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryAssignmentRecord>()
    .exec();
}

export async function acquireCourierTripLockAtomic(input: {
  courierId: Types.ObjectId;
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  onlineCutoff: Date;
  session: PersistenceSession;
}): Promise<UserRecord | null> {
  return UserModel.findOneAndUpdate(
    {
      _id: input.courierId,
      role: 'delivery',
      status: 'Active',
      emailVerifiedAt: { $ne: null },
      phoneVerifiedAt: { $ne: null },
      isAvailable: true,
      activeOrderId: null,
      activeAssignmentId: null,
      lastSeenAt: { $gte: input.onlineCutoff },
    },
    {
      $set: {
        activeOrderId: input.orderId,
        activeAssignmentId: input.assignmentId,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<UserRecord>()
    .exec();
}

export async function assignOrderToCourierAtomic(input: {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  courierId: Types.ObjectId;
  expectedVersion: number;
  now: Date;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: 'ReadyForPickup',
      currentAssignmentId: input.assignmentId,
      deliveryPartnerId: null,
      version: input.expectedVersion,
    },
    {
      $set: {
        orderStatus: 'Assigned',
        deliveryPartnerId: input.courierId,
        assignedAt: input.now,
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

export async function revokeActiveAssignmentAtomic(input: {
  assignmentId: Types.ObjectId;
  orderId: Types.ObjectId;
  expectedVersion?: number;
  reason: string;
  cancelledBy: Types.ObjectId;
  now: Date;
  session: PersistenceSession;
}): Promise<DeliveryAssignmentRecord | null> {
  const filter: Record<string, unknown> = {
    _id: input.assignmentId,
    orderId: input.orderId,
    status: { $in: ['Open', 'Assigned'] },
    isActive: true,
    custodyStatus: 'None',
  };
  if (input.expectedVersion !== undefined) {
    filter.version = input.expectedVersion;
  }

  return DeliveryAssignmentModel.findOneAndUpdate(
    filter,
    {
      $set: {
        status: 'Cancelled',
        isActive: false,
        cancelledAt: input.now,
        cancelledBy: input.cancelledBy,
        cancellationReason: input.reason.trim().slice(0, 500),
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryAssignmentRecord>()
    .exec();
}

export async function releaseCourierTripLockAtomic(input: {
  courierId: Types.ObjectId;
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  session: PersistenceSession;
}): Promise<UserRecord | null> {
  return UserModel.findOneAndUpdate(
    {
      _id: input.courierId,
      activeOrderId: input.orderId,
      activeAssignmentId: input.assignmentId,
    },
    {
      $set: {
        activeOrderId: null,
        activeAssignmentId: null,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<UserRecord>()
    .exec();
}

export async function revertOrderAssignmentToReadyAtomic(input: {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  expectedOrderVersion?: number;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  const filter: Record<string, unknown> = {
    _id: input.orderId,
    currentAssignmentId: input.assignmentId,
    orderStatus: { $in: ['ReadyForPickup', 'Assigned'] },
  };
  if (input.expectedOrderVersion !== undefined) {
    filter.version = input.expectedOrderVersion;
  }

  return OrderModel.findOneAndUpdate(
    filter,
    {
      $set: {
        orderStatus: 'ReadyForPickup',
        currentAssignmentId: null,
        deliveryPartnerId: null,
        assignedAt: null,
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

export async function listDueOpenAssignments(
  now: Date,
  limit = 50,
): Promise<DeliveryAssignmentRecord[]> {
  const boundedLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  return DeliveryAssignmentModel.find({
    status: 'Open',
    expiresAt: { $lte: now },
  })
    .sort({ expiresAt: 1, _id: 1 })
    .limit(boundedLimit)
    .lean<DeliveryAssignmentRecord[]>()
    .exec();
}

export async function expireOpenAssignmentAtomic(input: {
  assignmentId: Types.ObjectId;
  now: Date;
  session: PersistenceSession;
}): Promise<DeliveryAssignmentRecord | null> {
  return DeliveryAssignmentModel.findOneAndUpdate(
    {
      _id: input.assignmentId,
      status: 'Open',
      isActive: true,
      assignedTo: null,
      expiresAt: { $lte: input.now },
    },
    {
      $set: {
        status: 'Expired',
        isActive: false,
        expiredAt: input.now,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryAssignmentRecord>()
    .exec();
}

export async function clearExpiredOfferReferenceFromOrderAtomic(input: {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: 'ReadyForPickup',
      currentAssignmentId: input.assignmentId,
      deliveryPartnerId: null,
    },
    {
      $set: {
        currentAssignmentId: null,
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

export async function updateCourierAvailabilityAtomic(input: {
  courierId: Types.ObjectId;
  isAvailable: boolean;
  expectedVersion: number;
}): Promise<UserRecord | null> {
  const filter: Record<string, unknown> = {
    _id: input.courierId,
    role: 'delivery',
    status: 'Active',
    emailVerifiedAt: { $ne: null },
    phoneVerifiedAt: { $ne: null },
    version: input.expectedVersion,
  };
  if (input.isAvailable) {
    filter.activeOrderId = null;
    filter.activeAssignmentId = null;
  }

  return UserModel.findOneAndUpdate(
    filter,
    {
      $set: { isAvailable: input.isAvailable },
      $inc: { version: 1 },
    },
    {
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<UserRecord>()
    .exec();
}

export async function findDeclinedAssignmentIdsForCourier(
  courierId: Types.ObjectId,
): Promise<Types.ObjectId[]> {
  const docs = await AssignmentDeclineModel.find({ courierId }, { assignmentId: 1 })
    .lean<Array<{ assignmentId: Types.ObjectId }>>()
    .exec();
  return docs.map((doc) => doc.assignmentId);
}

export async function upsertAssignmentDeclineIdempotent(input: {
  assignmentId: Types.ObjectId;
  courierId: Types.ObjectId;
  declinedAt: Date;
}): Promise<{ created: boolean }> {
  const res = await AssignmentDeclineModel.updateOne(
    {
      assignmentId: input.assignmentId,
      courierId: input.courierId,
    },
    {
      $setOnInsert: {
        assignmentId: input.assignmentId,
        courierId: input.courierId,
        declinedAt: input.declinedAt,
      },
    },
    { upsert: true },
  ).exec();
  return { created: res.upsertedCount > 0 };
}

export async function listOpenEligibleOffers(input: {
  excludedAssignmentIds: readonly Types.ObjectId[];
  now: Date;
  limit: number;
  cursor?: DispatchOfferCursorPosition;
}): Promise<{ items: DeliveryAssignmentRecord[]; hasMore: boolean }> {
  const clauses: Array<Record<string, unknown>> = [
    { status: 'Open' },
    { isActive: true },
    { expiresAt: { $gt: input.now } },
  ];

  if (input.excludedAssignmentIds.length > 0) {
    clauses.push({ _id: { $nin: [...input.excludedAssignmentIds] } });
  }

  if (input.cursor) {
    const cursorDate = new Date(input.cursor.expiresAtMs);
    clauses.push({
      $or: [
        { expiresAt: { $gt: cursorDate } },
        { expiresAt: cursorDate, _id: { $gt: input.cursor.id } },
      ],
    });
  }

  const rows = await DeliveryAssignmentModel.find({ $and: clauses })
    .sort({ expiresAt: 1, _id: 1 })
    .limit(input.limit + 1)
    .lean<DeliveryAssignmentRecord[]>()
    .exec();

  const hasMore = rows.length > input.limit;
  return {
    items: hasMore ? rows.slice(0, input.limit) : rows,
    hasMore,
  };
}

export interface ListAdminDispatchInput {
  queue?: AdminDispatchQueue;
  status?: AssignmentStatus;
  courierId?: Types.ObjectId;
  orderId?: Types.ObjectId;
  custodyStatus?: CustodyStatus;
  limit: number;
  cursor?: AdminDispatchCursorPosition;
}

export interface RawAdminDispatchRow {
  order: OrderRecord;
  assignment: DeliveryAssignmentRecord | null;
  sortCreatedAt: Date;
  sortId: Types.ObjectId;
}

export async function listAdminDispatchRows(
  input: ListAdminDispatchInput,
): Promise<{ items: RawAdminDispatchRow[]; hasMore: boolean }> {
  const hasAssignmentSpecificFilter = Boolean(
    input.status || input.courierId || (input.custodyStatus && input.custodyStatus !== 'None'),
  );

  // Ready queue explicitly lists ReadyForPickup orders without an active assignment.
  if (input.queue === 'ready') {
    if (hasAssignmentSpecificFilter) {
      return { items: [], hasMore: false };
    }
    const orderClauses: Array<Record<string, unknown>> = [
      { orderStatus: 'ReadyForPickup' },
      { currentAssignmentId: null },
    ];
    if (input.orderId) {
      orderClauses.push({ _id: input.orderId });
    }
    if (input.cursor) {
      const cursorDate = new Date(input.cursor.createdAtMs);
      orderClauses.push({
        $or: [
          { createdAt: { $lt: cursorDate } },
          { createdAt: cursorDate, _id: { $lt: input.cursor.id } },
        ],
      });
    }

    const orders = await OrderModel.find({ $and: orderClauses })
      .sort({ createdAt: -1, _id: -1 })
      .limit(input.limit + 1)
      .lean<OrderRecord[]>()
      .exec();

    const hasMore = orders.length > input.limit;
    const sliced = hasMore ? orders.slice(0, input.limit) : orders;
    return {
      items: sliced.map((order) => ({
        order,
        assignment: null,
        sortCreatedAt: order.createdAt,
        sortId: order._id,
      })),
      hasMore,
    };
  }

  // Assignment-centric query when queue is 'open'/'assigned' or status/courierId/custodyStatus filter is present.
  if (
    input.queue === 'open' ||
    input.queue === 'assigned' ||
    input.status ||
    input.courierId ||
    input.custodyStatus
  ) {
    const clauses: Array<Record<string, unknown>> = [];
    if (input.queue === 'open') {
      clauses.push({ status: 'Open', isActive: true });
    } else if (input.queue === 'assigned') {
      clauses.push({ status: 'Assigned', isActive: true });
    } else if (input.queue === 'active') {
      clauses.push({ isActive: true });
    } else if (input.queue === 'failed') {
      clauses.push({ $or: [{ status: 'Failed' }, { custodyStatus: 'Held' }] });
    }

    if (input.status) {
      clauses.push({ status: input.status });
    }
    if (input.courierId) {
      clauses.push({ assignedTo: input.courierId });
    }
    if (input.orderId) {
      clauses.push({ orderId: input.orderId });
    }
    if (input.custodyStatus) {
      clauses.push({ custodyStatus: input.custodyStatus });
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

    const filter =
      clauses.length === 0 ? {} : clauses.length === 1 ? clauses[0]! : { $and: clauses };
    const assignments = await DeliveryAssignmentModel.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(input.limit + 1)
      .lean<DeliveryAssignmentRecord[]>()
      .exec();

    const hasMore = assignments.length > input.limit;
    const sliced = hasMore ? assignments.slice(0, input.limit) : assignments;
    const orderIds = sliced.map((a) => a.orderId);
    const orders =
      orderIds.length > 0
        ? await OrderModel.find({ _id: { $in: orderIds } })
            .lean<OrderRecord[]>()
            .exec()
        : [];
    const orderMap = new Map<string, OrderRecord>(orders.map((o) => [o._id.toHexString(), o]));

    const rows: RawAdminDispatchRow[] = [];
    for (const assignment of sliced) {
      const order = orderMap.get(assignment.orderId.toHexString());
      if (!order) {
        continue;
      }
      rows.push({
        order,
        assignment,
        sortCreatedAt: assignment.createdAt,
        sortId: assignment._id,
      });
    }
    return { items: rows, hasMore };
  }

  // Default, active, or failed order-centric dispatch queue
  const orderClauses: Array<Record<string, unknown>> = [];
  if (input.queue === 'active') {
    orderClauses.push({
      $or: [
        { currentAssignmentId: { $ne: null } },
        { orderStatus: { $in: ['Assigned', 'PickedUp', 'OutForDelivery'] } },
      ],
    });
  } else if (input.queue === 'failed') {
    if (input.orderId) {
      orderClauses.push({
        orderStatus: { $in: ['DeliveryFailed', 'PickedUp', 'OutForDelivery'] },
      });
    } else {
      orderClauses.push({ orderStatus: 'DeliveryFailed' });
    }
  } else {
    orderClauses.push({
      $or: [
        {
          orderStatus: {
            $in: ['ReadyForPickup', 'Assigned', 'PickedUp', 'OutForDelivery', 'DeliveryFailed'],
          },
        },
        { currentAssignmentId: { $ne: null } },
      ],
    });
  }

  if (input.orderId) {
    orderClauses.push({ _id: input.orderId });
  }
  if (input.cursor) {
    const cursorDate = new Date(input.cursor.createdAtMs);
    orderClauses.push({
      $or: [
        { createdAt: { $lt: cursorDate } },
        { createdAt: cursorDate, _id: { $lt: input.cursor.id } },
      ],
    });
  }

  const filter = orderClauses.length === 1 ? orderClauses[0]! : { $and: orderClauses };
  const orders = await OrderModel.find(filter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(input.limit + 1)
    .lean<OrderRecord[]>()
    .exec();

  const hasMore = orders.length > input.limit;
  const sliced = hasMore ? orders.slice(0, input.limit) : orders;

  const assignmentIds = sliced
    .map((o) => o.currentAssignmentId)
    .filter((id): id is Types.ObjectId => Boolean(id));
  const assignmentMap = await findDeliveryAssignmentsByIdsMap(assignmentIds);

  return {
    items: sliced.map((order) => ({
      order,
      assignment: order.currentAssignmentId
        ? (assignmentMap.get(order.currentAssignmentId.toHexString()) ?? null)
        : null,
      sortCreatedAt: order.createdAt,
      sortId: order._id,
    })),
    hasMore,
  };
}

// ---------------------------------------------------------------------------
// Stage 12 Trip Lifecycle, DeliveryOtp, Custody Resolution & GPS Telemetry
// ---------------------------------------------------------------------------

export type DeliveryOtpRecord = DeliveryOtpAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export async function findDeliveryOtpByAssignmentIdLean(
  assignmentId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<DeliveryOtpRecord | null> {
  const objId = typeof assignmentId === 'string' ? new Types.ObjectId(assignmentId) : assignmentId;
  return DeliveryOtpModel.findOne({ assignmentId: objId }, null, session ? { session } : undefined)
    .lean<DeliveryOtpRecord>()
    .exec();
}

export async function findDeliveryOtpByAssignmentIdWithCiphertextLean(
  assignmentId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<DeliveryOtpRecord | null> {
  const objId = typeof assignmentId === 'string' ? new Types.ObjectId(assignmentId) : assignmentId;
  return DeliveryOtpModel.findOne({ assignmentId: objId }, null, session ? { session } : undefined)
    .select('+ciphertext +nonce +authTag')
    .lean<DeliveryOtpRecord>()
    .exec();
}

export async function findDeliveryOtpByAssignmentIdWithVerifierLean(
  assignmentId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<DeliveryOtpRecord | null> {
  const objId = typeof assignmentId === 'string' ? new Types.ObjectId(assignmentId) : assignmentId;
  return DeliveryOtpModel.findOne({ assignmentId: objId }, null, session ? { session } : undefined)
    .select('+verifier')
    .lean<DeliveryOtpRecord>()
    .exec();
}

export async function createDeliveryOtpDocument(
  input: {
    orderId: Types.ObjectId;
    assignmentId: Types.ObjectId;
    customerId: Types.ObjectId;
    ciphertext: string;
    nonce: string;
    authTag: string;
    verifier: string;
    encryptionKeyId: string;
    verifierKeyId: string;
    codeVersion?: number;
    generatedAt: Date;
    expiresAt: Date;
    maxAttempts: number;
  },
  session: PersistenceSession,
): Promise<DeliveryOtpRecord> {
  const [created] = await DeliveryOtpModel.create(
    [
      {
        orderId: input.orderId,
        assignmentId: input.assignmentId,
        customerId: input.customerId,
        codeVersion: input.codeVersion ?? 1,
        ciphertext: input.ciphertext,
        nonce: input.nonce,
        authTag: input.authTag,
        verifier: input.verifier,
        encryptionKeyId: input.encryptionKeyId,
        verifierKeyId: input.verifierKeyId,
        generatedAt: input.generatedAt,
        expiresAt: input.expiresAt,
        failedAttempts: 0,
        totalFailedAttempts: 0,
        maxAttempts: input.maxAttempts,
        regenerationCount: 0,
        lastRegeneratedAt: null,
        consumedAt: null,
        invalidatedAt: null,
        version: 0,
      },
    ],
    { session },
  );
  if (!created) {
    throw new Error('Failed to create DeliveryOtp document.');
  }
  return created.toObject() as DeliveryOtpRecord;
}

export async function invalidateDeliveryOtpByAssignmentAtomic(input: {
  assignmentId: Types.ObjectId;
  now: Date;
  session: PersistenceSession;
}): Promise<DeliveryOtpRecord | null> {
  return DeliveryOtpModel.findOneAndUpdate(
    {
      assignmentId: input.assignmentId,
      invalidatedAt: null,
      consumedAt: null,
    },
    {
      $set: {
        invalidatedAt: input.now,
      },
      $unset: {
        ciphertext: 1,
        nonce: 1,
        authTag: 1,
        verifier: 1,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryOtpRecord>()
    .exec();
}

export async function incrementDeliveryOtpFailedAttemptAtomic(input: {
  otpId: Types.ObjectId;
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  codeVersion: number;
  maxAttempts: number;
  maxTotalFailedAttempts: number;
}): Promise<DeliveryOtpRecord | null> {
  return DeliveryOtpModel.findOneAndUpdate(
    {
      _id: input.otpId,
      orderId: input.orderId,
      assignmentId: input.assignmentId,
      codeVersion: input.codeVersion,
      consumedAt: null,
      invalidatedAt: null,
      failedAttempts: { $lt: input.maxAttempts },
      totalFailedAttempts: { $lt: input.maxTotalFailedAttempts },
    },
    {
      $inc: {
        failedAttempts: 1,
        totalFailedAttempts: 1,
        version: 1,
      },
    },
    {
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryOtpRecord>()
    .exec();
}

export async function rotateDeliveryOtpAtomic(input: {
  otpId: Types.ObjectId;
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  expectedCodeVersion: number;
  expectedOtpVersion: number;
  nextCodeVersion: number;
  ciphertext: string;
  nonce: string;
  authTag: string;
  verifier: string;
  encryptionKeyId: string;
  verifierKeyId: string;
  now: Date;
  expiresAt: Date;
  maxTotalFailedAttempts: number;
  maxRegenerations: number;
  session: PersistenceSession;
}): Promise<DeliveryOtpRecord | null> {
  return DeliveryOtpModel.findOneAndUpdate(
    {
      _id: input.otpId,
      orderId: input.orderId,
      assignmentId: input.assignmentId,
      codeVersion: input.expectedCodeVersion,
      version: input.expectedOtpVersion,
      consumedAt: null,
      invalidatedAt: null,
      totalFailedAttempts: { $lt: input.maxTotalFailedAttempts },
      regenerationCount: { $lt: input.maxRegenerations },
    },
    {
      $set: {
        codeVersion: input.nextCodeVersion,
        ciphertext: input.ciphertext,
        nonce: input.nonce,
        authTag: input.authTag,
        verifier: input.verifier,
        encryptionKeyId: input.encryptionKeyId,
        verifierKeyId: input.verifierKeyId,
        generatedAt: input.now,
        expiresAt: input.expiresAt,
        failedAttempts: 0,
        lastRegeneratedAt: input.now,
      },
      $inc: {
        regenerationCount: 1,
        version: 1,
      },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryOtpRecord>()
    .exec();
}

export async function consumeDeliveryOtpAtomic(input: {
  otpId: Types.ObjectId;
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  codeVersion: number;
  expectedOtpVersion: number;
  maxAttempts: number;
  maxTotalFailedAttempts: number;
  now: Date;
  session: PersistenceSession;
}): Promise<DeliveryOtpRecord | null> {
  return DeliveryOtpModel.findOneAndUpdate(
    {
      _id: input.otpId,
      orderId: input.orderId,
      assignmentId: input.assignmentId,
      codeVersion: input.codeVersion,
      version: input.expectedOtpVersion,
      consumedAt: null,
      invalidatedAt: null,
      expiresAt: { $gt: input.now },
      failedAttempts: { $lt: input.maxAttempts },
      totalFailedAttempts: { $lt: input.maxTotalFailedAttempts },
    },
    {
      $set: {
        consumedAt: input.now,
      },
      $unset: {
        ciphertext: 1,
        nonce: 1,
        authTag: 1,
        verifier: 1,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryOtpRecord>()
    .exec();
}

export async function completeDeliveryAssignmentAtomic(input: {
  assignmentId: Types.ObjectId;
  orderId: Types.ObjectId;
  courierId: Types.ObjectId;
  expectedVersion: number;
  now: Date;
  session: PersistenceSession;
}): Promise<DeliveryAssignmentRecord | null> {
  return DeliveryAssignmentModel.findOneAndUpdate(
    {
      _id: input.assignmentId,
      orderId: input.orderId,
      assignedTo: input.courierId,
      status: 'Assigned',
      isActive: true,
      custodyStatus: 'Held',
      startedAt: { $ne: null },
      completedAt: null,
      failedAt: null,
      cancelledAt: null,
      version: input.expectedVersion,
    },
    {
      $set: {
        status: 'Completed',
        isActive: false,
        completedAt: input.now,
        custodyStatus: 'Resolved',
        custodyResolvedAt: input.now,
        custodyResolvedBy: input.courierId,
        latestLocation: null,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryAssignmentRecord>()
    .exec();
}

export async function markOrderDeliveredAtomic(input: {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  courierId: Types.ObjectId;
  codPrimaryAttemptId?: Types.ObjectId;
  now: Date;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: 'OutForDelivery',
      currentAssignmentId: input.assignmentId,
      deliveryPartnerId: input.courierId,
    },
    {
      $set: {
        orderStatus: 'Delivered',
        deliveredAt: input.now,
        ...(input.codPrimaryAttemptId
          ? {
              paymentStatus: 'Paid',
              primaryPaymentAttemptId: input.codPrimaryAttemptId,
            }
          : {}),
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

export async function markAssignmentPickedUpAtomic(input: {
  assignmentId: Types.ObjectId;
  orderId: Types.ObjectId;
  courierId: Types.ObjectId;
  expectedVersion: number;
  now: Date;
  session: PersistenceSession;
}): Promise<DeliveryAssignmentRecord | null> {
  return DeliveryAssignmentModel.findOneAndUpdate(
    {
      _id: input.assignmentId,
      orderId: input.orderId,
      assignedTo: input.courierId,
      status: 'Assigned',
      isActive: true,
      custodyStatus: 'None',
      pickedUpAt: null,
      version: input.expectedVersion,
    },
    {
      $set: {
        pickedUpAt: input.now,
        custodyStatus: 'Held',
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryAssignmentRecord>()
    .exec();
}

export async function markOrderPickedUpAtomic(input: {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  courierId: Types.ObjectId;
  now: Date;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: 'Assigned',
      currentAssignmentId: input.assignmentId,
      deliveryPartnerId: input.courierId,
    },
    {
      $set: {
        orderStatus: 'PickedUp',
        pickedUpAt: input.now,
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

export async function markAssignmentStartedAtomic(input: {
  assignmentId: Types.ObjectId;
  orderId: Types.ObjectId;
  courierId: Types.ObjectId;
  expectedVersion: number;
  now: Date;
  session: PersistenceSession;
}): Promise<DeliveryAssignmentRecord | null> {
  return DeliveryAssignmentModel.findOneAndUpdate(
    {
      _id: input.assignmentId,
      orderId: input.orderId,
      assignedTo: input.courierId,
      status: 'Assigned',
      isActive: true,
      custodyStatus: 'Held',
      pickedUpAt: { $ne: null },
      startedAt: null,
      version: input.expectedVersion,
    },
    {
      $set: {
        startedAt: input.now,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryAssignmentRecord>()
    .exec();
}

export async function markOrderOutForDeliveryAtomic(input: {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  courierId: Types.ObjectId;
  now: Date;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: 'PickedUp',
      currentAssignmentId: input.assignmentId,
      deliveryPartnerId: input.courierId,
    },
    {
      $set: {
        orderStatus: 'OutForDelivery',
        outForDeliveryAt: input.now,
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

export async function failDeliveryAssignmentAtomic(input: {
  assignmentId: Types.ObjectId;
  orderId: Types.ObjectId;
  courierId: Types.ObjectId;
  expectedVersion: number;
  reasonType: FailureReasonType;
  failureReason: string;
  now: Date;
  session: PersistenceSession;
}): Promise<DeliveryAssignmentRecord | null> {
  return DeliveryAssignmentModel.findOneAndUpdate(
    {
      _id: input.assignmentId,
      orderId: input.orderId,
      assignedTo: input.courierId,
      status: 'Assigned',
      isActive: true,
      custodyStatus: 'Held',
      pickedUpAt: { $ne: null },
      version: input.expectedVersion,
    },
    {
      $set: {
        status: 'Failed',
        isActive: false,
        failedAt: input.now,
        failureReasonType: input.reasonType,
        failureReason: input.failureReason.trim().slice(0, 500),
        latestLocation: null,
      },
      $inc: { version: 1 },
    },
    {
      session: input.session,
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryAssignmentRecord>()
    .exec();
}

export async function markOrderDeliveryFailedAtomic(input: {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  courierId: Types.ObjectId;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: { $in: ['PickedUp', 'OutForDelivery'] },
      currentAssignmentId: input.assignmentId,
      deliveryPartnerId: input.courierId,
    },
    {
      $set: {
        orderStatus: 'DeliveryFailed',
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

export async function resolveFailedAssignmentCustodyAtomic(input: {
  assignmentId: Types.ObjectId;
  orderId: Types.ObjectId;
  decision: AdminResolveFailureDecision;
  items: AssignmentReturnResolutionItemRecord[];
  reason: string;
  adminId: Types.ObjectId;
  allowCustodyHeldOverride?: boolean;
  now: Date;
  session: PersistenceSession;
}): Promise<DeliveryAssignmentRecord | null> {
  const nextCustodyStatus: CustodyStatus = input.decision === 'Retry' ? 'Returned' : 'Resolved';
  const setFields: Record<string, unknown> = {
    custodyStatus: nextCustodyStatus,
    custodyResolvedAt: input.now,
    custodyResolvedBy: input.adminId,
    returnResolution: {
      decision: input.decision,
      items: input.items,
      reason: input.reason.trim().slice(0, 300),
      resolvedBy: input.adminId,
      resolvedAt: input.now,
    },
  };
  if (input.allowCustodyHeldOverride) {
    setFields.status = 'Failed';
    setFields.isActive = false;
    setFields.failedAt = input.now;
    setFields.failureReasonType = 'Other';
    setFields.failureReason = input.reason.trim().slice(0, 500);
  }
  const assignmentFilter = input.allowCustodyHeldOverride
    ? {
        _id: input.assignmentId,
        orderId: input.orderId,
        custodyStatus: 'Held' as const,
        $or: [
          { status: 'Failed' as const, isActive: false },
          { status: 'Assigned' as const, isActive: true, pickedUpAt: { $ne: null } },
        ],
      }
    : {
        _id: input.assignmentId,
        orderId: input.orderId,
        custodyStatus: 'Held' as const,
        status: 'Failed' as const,
        isActive: false,
      };
  return DeliveryAssignmentModel.findOneAndUpdate(
    assignmentFilter,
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
    .lean<DeliveryAssignmentRecord>()
    .exec();
}

export async function revertOrderAfterFailureRetryAtomic(input: {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  expectedVersion: number;
  allowCustodyHeldOverride?: boolean;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  const allowedStatuses: Array<'DeliveryFailed' | 'PickedUp' | 'OutForDelivery'> =
    input.allowCustodyHeldOverride
      ? ['DeliveryFailed', 'PickedUp', 'OutForDelivery']
      : ['DeliveryFailed'];
  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: { $in: allowedStatuses },
      currentAssignmentId: input.assignmentId,
      version: input.expectedVersion,
    },
    {
      $set: {
        orderStatus: 'ReadyForPickup',
        currentAssignmentId: null,
        deliveryPartnerId: null,
        assignedAt: null,
        pickedUpAt: null,
        outForDeliveryAt: null,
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

export async function cancelOrderAfterFailureAtomic(input: {
  orderId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  expectedVersion: number;
  reason: string;
  adminId: Types.ObjectId;
  targetPaymentStatus?: Extract<PaymentStatus, 'RefundPending'> | null;
  allowCustodyHeldOverride?: boolean;
  now: Date;
  session: PersistenceSession;
}): Promise<OrderRecord | null> {
  const setFields: Record<string, unknown> = {
    orderStatus: 'Cancelled',
    cancellationReason: input.reason.trim().slice(0, 300),
    cancelledAt: input.now,
    cancelledBy: input.adminId,
    currentAssignmentId: null,
    deliveryPartnerId: null,
  };
  if (input.targetPaymentStatus) {
    setFields.paymentStatus = input.targetPaymentStatus;
  }

  const allowedStatuses: Array<'DeliveryFailed' | 'PickedUp' | 'OutForDelivery'> =
    input.allowCustodyHeldOverride
      ? ['DeliveryFailed', 'PickedUp', 'OutForDelivery']
      : ['DeliveryFailed'];

  return OrderModel.findOneAndUpdate(
    {
      _id: input.orderId,
      orderStatus: { $in: allowedStatuses },
      currentAssignmentId: input.assignmentId,
      version: input.expectedVersion,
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
    .lean<OrderRecord>()
    .exec();
}

/**
 * Conditionally persists live courier GPS coordinates directly on `DeliveryAssignment.latestLocation`.
 * Intentionally does NOT increment `Order.version` or `DeliveryAssignment.version` so high-frequency
 * telemetry never triggers false optimistic-lock conflicts against order/trip state transitions.
 */
export async function upsertDeliveryLocationConditionalAtomic(input: {
  assignmentId: Types.ObjectId;
  courierId: Types.ObjectId;
  location: AssignmentLatestLocationRecord;
}): Promise<DeliveryAssignmentRecord | null> {
  return DeliveryAssignmentModel.findOneAndUpdate(
    {
      _id: input.assignmentId,
      assignedTo: input.courierId,
      status: 'Assigned',
      isActive: true,
      custodyStatus: 'Held',
      startedAt: { $ne: null },
      failedAt: null,
      cancelledAt: null,
      completedAt: null,
      $or: [
        { latestLocation: null },
        { 'latestLocation.streamEpoch': { $ne: input.location.streamEpoch } },
        { 'latestLocation.sequence': { $lt: input.location.sequence } },
      ],
    },
    {
      $set: {
        latestLocation: input.location,
      },
    },
    {
      returnDocument: 'after',
      runValidators: true,
    },
  )
    .lean<DeliveryAssignmentRecord>()
    .exec();
}
