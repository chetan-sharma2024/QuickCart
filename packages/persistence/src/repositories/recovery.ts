import { Types } from 'mongoose';
import {
  ObjectIdSchema,
  type AssignmentStatus,
  type AttemptStatus,
  type JobStatus,
  type RecoveryFilterKind,
  type RecoveryQueueStatusFilter,
  type RecoveryRetryKind,
  type RefundStatus,
} from '@quickcart/contracts';
import {
  DeliveryAssignmentModel,
  type DeliveryAssignmentAttrs,
} from '../models/DeliveryAssignmentModel.js';
import { EventOutboxModel, type EventOutboxAttrs } from '../models/EventOutboxModel.js';
import {
  InventoryReservationModel,
  type InventoryReservationAttrs,
} from '../models/InventoryReservationModel.js';
import { OperationJobModel, type OperationJobAttrs } from '../models/OperationJobModel.js';
import { OrderModel, type OrderAttrs } from '../models/OrderModel.js';
import { PaymentAttemptModel, type PaymentAttemptAttrs } from '../models/PaymentAttemptModel.js';
import { RefundModel, type RefundAttrs } from '../models/RefundModel.js';
import { WebhookEventModel, type WebhookEventAttrs } from '../models/WebhookEventModel.js';
import type { PersistenceSession } from '../transactions.js';

export type OperationJobRecoveryRecord = OperationJobAttrs & { _id: Types.ObjectId };
export type EventOutboxRecoveryRecord = EventOutboxAttrs & { _id: Types.ObjectId };
export type WebhookEventRecoveryRecord = WebhookEventAttrs & { _id: Types.ObjectId };

export type RecoveryWorkRecord =
  | { kind: 'job'; record: OperationJobRecoveryRecord }
  | { kind: 'outbox'; record: EventOutboxRecoveryRecord }
  | { kind: 'webhook'; record: WebhookEventRecoveryRecord };

export async function findRecoveryWorkItemByKindAndId(
  kind: RecoveryRetryKind,
  id: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<RecoveryWorkRecord | null> {
  const objectId = typeof id === 'string' ? new Types.ObjectId(ObjectIdSchema.parse(id)) : id;
  const opts = session ? { session } : undefined;

  if (kind === 'job') {
    const doc = await OperationJobModel.findById(objectId, null, opts)
      .lean<OperationJobRecoveryRecord>()
      .exec();
    return doc ? { kind: 'job', record: doc } : null;
  }
  if (kind === 'outbox') {
    const doc = await EventOutboxModel.findById(objectId, null, opts)
      .lean<EventOutboxRecoveryRecord>()
      .exec();
    return doc ? { kind: 'outbox', record: doc } : null;
  }
  const doc = await WebhookEventModel.findById(objectId, null, opts)
    .lean<WebhookEventRecoveryRecord>()
    .exec();
  return doc ? { kind: 'webhook', record: doc } : null;
}

export async function requeueRecoveryWorkAtomic(params: {
  kind: RecoveryRetryKind;
  id: Types.ObjectId;
  nextMaxAttempts: number;
  adminId: Types.ObjectId;
  reason: string;
  now: Date;
  session?: PersistenceSession;
}): Promise<RecoveryWorkRecord | null> {
  const filter: Record<string, unknown> = {
    _id: params.id,
    status: { $in: ['Pending', 'Retry', 'DeadLetter', 'Processing'] },
    $or: [
      { status: { $ne: 'Processing' } },
      { leaseUntil: null },
      { leaseUntil: { $lte: params.now } },
    ],
  };

  const updateSet: Record<string, unknown> = {
    status: 'Pending',
    maxAttempts: params.nextMaxAttempts,
    nextAttemptAt: params.now,
    leaseUntil: null,
    leaseToken: null,
    purgeAt: null,
    resolvedAt: params.now,
    resolvedBy: params.adminId,
    resolutionReason: params.reason,
  };

  const opts = {
    returnDocument: 'after' as const,
    ...(params.session ? { session: params.session } : {}),
  };

  if (params.kind === 'job') {
    const updated = await OperationJobModel.findOneAndUpdate(filter, { $set: updateSet }, opts)
      .lean<OperationJobRecoveryRecord>()
      .exec();
    return updated ? { kind: 'job', record: updated } : null;
  }

  if (params.kind === 'outbox') {
    const updated = await EventOutboxModel.findOneAndUpdate(filter, { $set: updateSet }, opts)
      .lean<EventOutboxRecoveryRecord>()
      .exec();
    return updated ? { kind: 'outbox', record: updated } : null;
  }

  const updated = await WebhookEventModel.findOneAndUpdate(
    filter,
    {
      $set: updateSet,
      $inc: { version: 1 },
    },
    opts,
  )
    .lean<WebhookEventRecoveryRecord>()
    .exec();
  return updated ? { kind: 'webhook', record: updated } : null;
}

export interface RecoveryRawCollectionsInput {
  kind: RecoveryFilterKind;
  status: RecoveryQueueStatusFilter;
  fromUtc?: Date;
  toUtc?: Date;
  now: Date;
  perCollectionLimit: number;
}

export interface RecoveryRawCollectionsSnapshot {
  operationJobs: OperationJobRecoveryRecord[];
  eventOutboxes: EventOutboxRecoveryRecord[];
  webhookEvents: WebhookEventRecoveryRecord[];
  paymentAttempts: Array<PaymentAttemptAttrs & { _id: Types.ObjectId }>;
  refunds: Array<RefundAttrs & { _id: Types.ObjectId }>;
  overdueReservations: Array<InventoryReservationAttrs & { _id: Types.ObjectId }>;
  assignments: Array<DeliveryAssignmentAttrs & { _id: Types.ObjectId }>;
  deliveryFailedOrders: Array<OrderAttrs & { _id: Types.ObjectId }>;
  ordersById: Map<
    string,
    { _id: Types.ObjectId; orderNumber: string; orderStatus: string; paymentStatus: string }
  >;
}

function buildDateRangeFilter(
  field: string,
  fromUtc?: Date,
  toUtc?: Date,
): Record<string, unknown> {
  if (!fromUtc && !toUtc) {
    return {};
  }
  const range: Record<string, Date> = {};
  if (fromUtc) range['$gte'] = fromUtc;
  if (toUtc) range['$lt'] = toUtc;
  return { [field]: range };
}

export async function queryRecoveryCollectionsSnapshot(
  input: RecoveryRawCollectionsInput,
): Promise<RecoveryRawCollectionsSnapshot> {
  const limit = Math.max(10, Math.min(input.perCollectionLimit, 200));
  const includeKind = (k: RecoveryFilterKind) => input.kind === 'all' || input.kind === k;

  const workStatuses: JobStatus[] =
    input.status === 'all'
      ? ['DeadLetter', 'Retry', 'Processing']
      : input.status === 'Pending' ||
          input.status === 'Processing' ||
          input.status === 'Retry' ||
          input.status === 'DeadLetter'
        ? [input.status]
        : [];

  const paymentStatuses: AttemptStatus[] =
    input.status === 'all'
      ? ['Failed', 'Expired']
      : input.status === 'Failed' || input.status === 'Expired'
        ? [input.status]
        : [];

  const refundStatuses: RefundStatus[] =
    input.status === 'all'
      ? ['RefundFailed', 'RefundPending']
      : input.status === 'RefundFailed' || input.status === 'RefundPending'
        ? [input.status]
        : [];

  const assignmentFilter: Record<string, unknown> | null = (() => {
    if (!includeKind('assignment') && !includeKind('custody')) {
      return null;
    }
    if (includeKind('custody') && !includeKind('assignment')) {
      if (input.status === 'all' || input.status === 'Held' || input.status === 'Failed') {
        return { status: 'Failed' satisfies AssignmentStatus, custodyStatus: 'Held' };
      }
      return null;
    }
    if (input.status === 'Held') {
      return { status: 'Failed' satisfies AssignmentStatus, custodyStatus: 'Held' };
    }
    if (input.status === 'Failed') {
      return { status: 'Failed' satisfies AssignmentStatus };
    }
    if (input.status === 'Expired') {
      return { status: 'Expired' satisfies AssignmentStatus };
    }
    if (input.status === 'all') {
      return {
        $or: [
          { status: 'Expired' satisfies AssignmentStatus },
          { status: 'Failed' satisfies AssignmentStatus, custodyStatus: 'Held' },
        ],
      };
    }
    return null;
  })();

  const [
    operationJobs,
    eventOutboxes,
    webhookEvents,
    paymentAttempts,
    refunds,
    overdueReservations,
    assignments,
    deliveryFailedOrders,
  ] = await Promise.all([
    includeKind('job') && workStatuses.length > 0
      ? OperationJobModel.find({
          status: { $in: workStatuses },
          ...buildDateRangeFilter('updatedAt', input.fromUtc, input.toUtc),
        })
          .sort({ updatedAt: -1, _id: -1 })
          .limit(limit)
          .lean<OperationJobRecoveryRecord[]>()
          .exec()
      : Promise.resolve([]),

    includeKind('outbox') && workStatuses.length > 0
      ? EventOutboxModel.find({
          status: { $in: workStatuses },
          ...buildDateRangeFilter('updatedAt', input.fromUtc, input.toUtc),
        })
          .sort({ updatedAt: -1, _id: -1 })
          .limit(limit)
          .lean<EventOutboxRecoveryRecord[]>()
          .exec()
      : Promise.resolve([]),

    includeKind('webhook') && workStatuses.length > 0
      ? WebhookEventModel.find({
          status: { $in: workStatuses },
          ...buildDateRangeFilter('receivedAt', input.fromUtc, input.toUtc),
        })
          .sort({ receivedAt: -1, _id: -1 })
          .limit(limit)
          .lean<WebhookEventRecoveryRecord[]>()
          .exec()
      : Promise.resolve([]),

    includeKind('payment') && paymentStatuses.length > 0
      ? PaymentAttemptModel.find({
          status: { $in: paymentStatuses },
          ...buildDateRangeFilter('createdAt', input.fromUtc, input.toUtc),
        })
          .sort({ createdAt: -1, _id: -1 })
          .limit(limit)
          .lean<Array<PaymentAttemptAttrs & { _id: Types.ObjectId }>>()
          .exec()
      : Promise.resolve([]),

    includeKind('refund') && refundStatuses.length > 0
      ? RefundModel.find({
          status: { $in: refundStatuses },
          ...buildDateRangeFilter('createdAt', input.fromUtc, input.toUtc),
        })
          .sort({ createdAt: -1, _id: -1 })
          .limit(limit)
          .lean<Array<RefundAttrs & { _id: Types.ObjectId }>>()
          .exec()
      : Promise.resolve([]),

    includeKind('reservation') && (input.status === 'all' || input.status === 'Expired')
      ? InventoryReservationModel.find({
          status: 'Active',
          expiresAt: { $lte: input.now },
          ...buildDateRangeFilter('expiresAt', input.fromUtc, input.toUtc),
        })
          .sort({ expiresAt: -1, _id: -1 })
          .limit(limit)
          .lean<Array<InventoryReservationAttrs & { _id: Types.ObjectId }>>()
          .exec()
      : Promise.resolve([]),

    assignmentFilter !== null
      ? DeliveryAssignmentModel.find({
          ...assignmentFilter,
          ...buildDateRangeFilter('updatedAt', input.fromUtc, input.toUtc),
        })
          .sort({ updatedAt: -1, _id: -1 })
          .limit(limit)
          .lean<Array<DeliveryAssignmentAttrs & { _id: Types.ObjectId }>>()
          .exec()
      : Promise.resolve([]),

    includeKind('custody') &&
    (input.status === 'all' || input.status === 'Failed' || input.status === 'Held')
      ? OrderModel.find({
          orderStatus: 'DeliveryFailed',
          ...buildDateRangeFilter('updatedAt', input.fromUtc, input.toUtc),
        })
          .sort({ updatedAt: -1, _id: -1 })
          .limit(limit)
          .lean<Array<OrderAttrs & { _id: Types.ObjectId }>>()
          .exec()
      : Promise.resolve([]),
  ]);

  const orderIds = new Set<string>();
  for (const job of operationJobs) {
    if (job.aggregateType === 'Order') orderIds.add(job.aggregateId.toHexString());
    const pOrderId = job.payload?.['orderId'];
    if (typeof pOrderId === 'string' && ObjectIdSchema.safeParse(pOrderId).success) {
      orderIds.add(pOrderId);
    }
  }
  for (const ev of eventOutboxes) {
    if (ev.aggregateType === 'Order') orderIds.add(ev.aggregateId.toHexString());
  }
  for (const wh of webhookEvents) {
    if (wh.orderId) orderIds.add(wh.orderId.toHexString());
  }
  for (const p of paymentAttempts) orderIds.add(p.orderId.toHexString());
  for (const r of refunds) orderIds.add(r.orderId.toHexString());
  for (const res of overdueReservations) orderIds.add(res.orderId.toHexString());
  for (const a of assignments) orderIds.add(a.orderId.toHexString());
  for (const o of deliveryFailedOrders) orderIds.add(o._id.toHexString());

  const orderDocs =
    orderIds.size > 0
      ? await OrderModel.find(
          { _id: { $in: Array.from(orderIds).map((id) => new Types.ObjectId(id)) } },
          { _id: 1, orderNumber: 1, orderStatus: 1, paymentStatus: 1 },
        )
          .lean<
            Array<{
              _id: Types.ObjectId;
              orderNumber: string;
              orderStatus: string;
              paymentStatus: string;
            }>
          >()
          .exec()
      : [];

  return {
    operationJobs,
    eventOutboxes,
    webhookEvents,
    paymentAttempts,
    refunds,
    overdueReservations,
    assignments,
    deliveryFailedOrders,
    ordersById: new Map(orderDocs.map((o) => [o._id.toHexString(), o])),
  };
}
