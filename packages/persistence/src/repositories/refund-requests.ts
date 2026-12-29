import { Types } from 'mongoose';
import type {
  PaymentMethod,
  RefundRequestReason,
  RefundRequestStatus,
} from '@quickcart/contracts';
import {
  RefundRequestModel,
  type RefundEvidenceImageRecord,
  type RefundRequestAttrs,
  type RefundRequestItemRecord,
} from '../models/RefundRequestModel.js';
import { RefundModel } from '../models/RefundModel.js';
import { escapeRegexLiteral } from './users.js';
import type { PersistenceSession } from '../transactions.js';

export type RefundRequestRecord = RefundRequestAttrs & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export interface CreateRefundRequestRecordInput {
  orderId: Types.ObjectId;
  orderNumber: string;
  userId: Types.ObjectId;
  customerName: string;
  customerEmail: string | null;
  paymentMethod: PaymentMethod;
  isFullOrder: boolean;
  items: RefundRequestItemRecord[];
  reason: RefundRequestReason;
  note: string;
  evidenceImages: RefundEvidenceImageRecord[];
  currency: string;
  orderTotalMinor: number;
  requestedAmountMinor: number;
}

export async function findRefundRequestByIdLean(
  id: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<RefundRequestRecord | null> {
  const objId = typeof id === 'string' ? new Types.ObjectId(id) : id;
  return RefundRequestModel.findById(objId, null, session ? { session } : undefined)
    .lean<RefundRequestRecord>()
    .exec();
}

export async function listRefundRequestsByOrderIdLean(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<RefundRequestRecord[]> {
  const objId = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return RefundRequestModel.find({ orderId: objId }, null, session ? { session } : undefined)
    .sort({ createdAt: -1, _id: -1 })
    .lean<RefundRequestRecord[]>()
    .exec();
}

export async function findActiveRefundRequestForOrderLean(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<RefundRequestRecord | null> {
  const objId = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  return RefundRequestModel.findOne(
    { orderId: objId, status: { $in: ['PENDING', 'APPROVED'] } },
    null,
    session ? { session } : undefined,
  )
    .lean<RefundRequestRecord>()
    .exec();
}

export async function sumRefundedAmountForOrder(
  orderId: string | Types.ObjectId,
  session?: PersistenceSession,
): Promise<number> {
  const objId = typeof orderId === 'string' ? new Types.ObjectId(orderId) : orderId;
  const [manualRequests, ledgerRefunds] = await Promise.all([
    RefundRequestModel.find(
      { orderId: objId, status: 'REFUNDED' },
      { approvedAmountMinor: 1, requestedAmountMinor: 1, ledgerEntryId: 1 },
      session ? { session } : undefined,
    )
      .lean<
        Array<{
          approvedAmountMinor: number | null;
          requestedAmountMinor: number;
          ledgerEntryId: Types.ObjectId | null;
        }>
      >()
      .exec(),
    RefundModel.find(
      { orderId: objId, status: 'Refunded' },
      { _id: 1, amountMinor: 1 },
      session ? { session } : undefined,
    )
      .lean<Array<{ _id: Types.ObjectId; amountMinor: number }>>()
      .exec(),
  ]);

  // Avoid double-counting when a manual RefundRequest links directly to a RefundModel entry.
  const linkedLedgerIds = new Set<string>();
  let total = 0;
  for (const req of manualRequests) {
    total += req.approvedAmountMinor ?? req.requestedAmountMinor;
    if (req.ledgerEntryId) {
      linkedLedgerIds.add(req.ledgerEntryId.toHexString());
    }
  }
  for (const refund of ledgerRefunds) {
    if (!linkedLedgerIds.has(refund._id.toHexString())) {
      total += refund.amountMinor;
    }
  }
  return total;
}

export async function createRefundRequestRecord(
  input: CreateRefundRequestRecordInput,
  session?: PersistenceSession,
): Promise<RefundRequestRecord> {
  const doc = new RefundRequestModel({
    ...input,
    approvedAmountMinor: null,
    status: 'PENDING',
    adminNote: null,
    reviewedBy: null,
    reviewedAt: null,
    refundedAt: null,
    ledgerEntryId: null,
    paymentRefundRef: null,
    stripeRefundAttempted: false,
    stripeRefundError: null,
    version: 0,
  });
  await doc.save(session ? { session } : undefined);
  return doc.toObject() as unknown as RefundRequestRecord;
}

export interface ListAdminRefundRequestsFilter {
  status?: RefundRequestStatus;
  orderId?: Types.ObjectId;
  search?: string;
  limit: number;
}

export async function listAdminRefundRequestsLean(
  filter: ListAdminRefundRequestsFilter,
): Promise<RefundRequestRecord[]> {
  const query: Record<string, unknown> = {};
  if (filter.status) {
    query['status'] = filter.status;
  }
  if (filter.orderId) {
    query['orderId'] = filter.orderId;
  }
  if (filter.search?.trim()) {
    const pattern = new RegExp(escapeRegexLiteral(filter.search.trim()), 'i');
    query['$or'] = [{ orderNumber: pattern }, { customerName: pattern }, { customerEmail: pattern }];
  }

  return RefundRequestModel.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .limit(filter.limit)
    .lean<RefundRequestRecord[]>()
    .exec();
}

export async function countRefundRequestsByStatus(): Promise<{
  ALL: number;
  PENDING: number;
  APPROVED: number;
  REJECTED: number;
  REFUNDED: number;
}> {
  const rows = await RefundRequestModel.aggregate<{ _id: RefundRequestStatus; count: number }>([
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]).exec();

  const counts = { ALL: 0, PENDING: 0, APPROVED: 0, REJECTED: 0, REFUNDED: 0 };
  for (const row of rows) {
    if (row._id in counts) {
      counts[row._id] = row.count;
      counts.ALL += row.count;
    }
  }
  return counts;
}

export async function transitionRefundRequestWithVersion(
  input: {
    id: Types.ObjectId;
    expectedVersion: number;
    expectedStatuses: readonly RefundRequestStatus[];
    set: Partial<
      Pick<
        RefundRequestAttrs,
        | 'status'
        | 'approvedAmountMinor'
        | 'adminNote'
        | 'reviewedBy'
        | 'reviewedAt'
        | 'refundedAt'
        | 'ledgerEntryId'
        | 'paymentRefundRef'
        | 'stripeRefundAttempted'
        | 'stripeRefundError'
      >
    >;
  },
  session?: PersistenceSession,
): Promise<RefundRequestRecord | null> {
  return RefundRequestModel.findOneAndUpdate(
    {
      _id: input.id,
      version: input.expectedVersion,
      status: { $in: [...input.expectedStatuses] },
    },
    {
      $set: input.set,
      $inc: { version: 1 },
    },
    {
      new: true,
      runValidators: true,
      ...(session ? { session } : {}),
    },
  )
    .lean<RefundRequestRecord>()
    .exec();
}
