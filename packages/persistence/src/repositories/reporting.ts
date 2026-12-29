import { Types, type PipelineStage } from 'mongoose';
import {
  ORDER_STATUSES,
  type AdminCourierEarningsSort,
  type OrderStatus,
} from '@quickcart/contracts';
import { DeliveryAssignmentModel } from '../models/DeliveryAssignmentModel.js';
import { GroceryItemModel } from '../models/GroceryItemModel.js';
import { OrderModel } from '../models/OrderModel.js';
import { PaymentAttemptModel } from '../models/PaymentAttemptModel.js';
import { RefundModel } from '../models/RefundModel.js';
import { UserModel } from '../models/UserModel.js';
import type { DeliveryAssignmentRecord } from './dispatch.js';

export interface ReportingDateWindowInput {
  startUtc: Date;
  endUtcExclusive: Date;
  timeZone: string;
}

export interface CompletedGrossSalesAggResult {
  totalGrossMinor: number;
  totalOrderCount: number;
  dailyMap: Map<string, { grossMinor: number; orderCount: number }>;
}

export interface DailyAmountAggResult {
  totalMinor: number;
  dailyMap: Map<string, number>;
}

export interface CourierEarnedTotalsAggResult {
  totalEarningsMinor: number;
  totalCount: number;
  dailyMap: Map<string, { earningsMinor: number; count: number }>;
}

export interface CourierCompletedAssignmentCursor {
  completedAt: Date;
  id: Types.ObjectId;
}

export interface ListCourierCompletedAssignmentsInput {
  courierId: Types.ObjectId | string;
  startUtc: Date;
  endUtcExclusive: Date;
  limit: number;
  cursor?: CourierCompletedAssignmentCursor;
}

export interface ListCourierCompletedAssignmentsResult {
  items: DeliveryAssignmentRecord[];
  hasMore: boolean;
}

export interface AdminCourierEarningsCursorPosition {
  sort: AdminCourierEarningsSort;
  earnedMinor?: number;
  completedCount?: number;
  nameLower?: string;
  courierId: Types.ObjectId;
}

export interface AdminCourierEarningsAggRow {
  courierId: Types.ObjectId;
  name: string;
  nameLower: string;
  completedCount: number;
  earnedMinor: number;
}

export interface ListAdminCourierEarningsInput {
  startUtc: Date;
  endUtcExclusive: Date;
  courierId?: Types.ObjectId | string;
  limit: number;
  sort: AdminCourierEarningsSort;
  cursor?: AdminCourierEarningsCursorPosition;
}

export interface ListAdminCourierEarningsResult {
  items: AdminCourierEarningsAggRow[];
  hasMore: boolean;
}

export interface OperationalSnapshotAggResult {
  orderCountsByStatus: Record<OrderStatus, number>;
  lowStockCount: number;
  pendingDispatchCount: number;
  activeCourierCount: number;
}

const PAID_OR_REFUNDED_PAYMENT_STATUSES = [
  'Paid',
  'RefundPending',
  'Refunded',
  'RefundFailed',
] as const;

export async function aggregateCompletedGrossSales(
  input: ReportingDateWindowInput,
): Promise<CompletedGrossSalesAggResult> {
  const rows = await OrderModel.aggregate<{
    _id: string;
    grossMinor: number;
    orderCount: number;
  }>([
    {
      $match: {
        orderStatus: 'Delivered',
        deliveredAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
        paymentStatus: { $in: [...PAID_OR_REFUNDED_PAYMENT_STATUSES] },
      },
    },
    {
      $project: {
        date: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$deliveredAt',
            timezone: input.timeZone,
          },
        },
        totalMinor: '$pricing.totalMinor',
      },
    },
    {
      $group: {
        _id: '$date',
        grossMinor: { $sum: '$totalMinor' },
        orderCount: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ]).exec();

  const dailyMap = new Map<string, { grossMinor: number; orderCount: number }>();
  let totalGrossMinor = 0;
  let totalOrderCount = 0;
  for (const row of rows) {
    const gross = Number(row.grossMinor ?? 0);
    const count = Number(row.orderCount ?? 0);
    dailyMap.set(row._id, { grossMinor: gross, orderCount: count });
    totalGrossMinor += gross;
    totalOrderCount += count;
  }

  return { totalGrossMinor, totalOrderCount, dailyMap };
}

export async function aggregateOnlineReceipts(
  input: ReportingDateWindowInput,
): Promise<DailyAmountAggResult> {
  const rows = await PaymentAttemptModel.aggregate<{
    _id: string;
    amountMinor: number;
  }>([
    {
      $match: {
        method: 'stripe',
        status: 'Paid',
        paidAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
      },
    },
    {
      $project: {
        date: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$paidAt',
            timezone: input.timeZone,
          },
        },
        settled: { $ifNull: ['$settledAmountMinor', '$amountMinor'] },
      },
    },
    {
      $group: {
        _id: '$date',
        amountMinor: { $sum: '$settled' },
      },
    },
    { $sort: { _id: 1 } },
  ]).exec();

  const dailyMap = new Map<string, number>();
  let totalMinor = 0;
  for (const row of rows) {
    const amount = Number(row.amountMinor ?? 0);
    dailyMap.set(row._id, amount);
    totalMinor += amount;
  }
  return { totalMinor, dailyMap };
}

export async function aggregateCodCollections(
  input: ReportingDateWindowInput,
): Promise<DailyAmountAggResult> {
  const rows = await PaymentAttemptModel.aggregate<{
    _id: string;
    amountMinor: number;
  }>([
    {
      $match: {
        method: 'cod',
        status: 'Paid',
        $or: [
          { collectionConfirmedAt: { $gte: input.startUtc, $lt: input.endUtcExclusive } },
          {
            collectionConfirmedAt: null,
            paidAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
          },
        ],
      },
    },
    {
      $project: {
        effectiveDate: { $ifNull: ['$collectionConfirmedAt', '$paidAt'] },
        settled: { $ifNull: ['$settledAmountMinor', '$amountMinor'] },
      },
    },
    {
      $project: {
        date: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$effectiveDate',
            timezone: input.timeZone,
          },
        },
        settled: 1,
      },
    },
    {
      $group: {
        _id: '$date',
        amountMinor: { $sum: '$settled' },
      },
    },
    { $sort: { _id: 1 } },
  ]).exec();

  const dailyMap = new Map<string, number>();
  let totalMinor = 0;
  for (const row of rows) {
    const amount = Number(row.amountMinor ?? 0);
    dailyMap.set(row._id, amount);
    totalMinor += amount;
  }
  return { totalMinor, dailyMap };
}

export async function aggregateConfirmedRefunds(
  input: ReportingDateWindowInput,
): Promise<DailyAmountAggResult> {
  const rows = await RefundModel.aggregate<{
    _id: string;
    amountMinor: number;
  }>([
    {
      $match: {
        status: 'Refunded',
        refundedAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
      },
    },
    {
      $project: {
        date: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$refundedAt',
            timezone: input.timeZone,
          },
        },
        amountMinor: '$amountMinor',
      },
    },
    {
      $group: {
        _id: '$date',
        amountMinor: { $sum: '$amountMinor' },
      },
    },
    { $sort: { _id: 1 } },
  ]).exec();

  const dailyMap = new Map<string, number>();
  let totalMinor = 0;
  for (const row of rows) {
    const amount = Number(row.amountMinor ?? 0);
    dailyMap.set(row._id, amount);
    totalMinor += amount;
  }
  return { totalMinor, dailyMap };
}

export async function aggregateCourierEarnedTotals(
  input: ReportingDateWindowInput & { courierId?: Types.ObjectId | string },
): Promise<CourierEarnedTotalsAggResult> {
  const courierObjId =
    input.courierId !== undefined
      ? typeof input.courierId === 'string'
        ? new Types.ObjectId(input.courierId)
        : input.courierId
      : undefined;

  const rows = await DeliveryAssignmentModel.aggregate<{
    _id: string;
    earningsMinor: number;
    count: number;
  }>([
    {
      $match: {
        ...(courierObjId ? { assignedTo: courierObjId } : {}),
        status: 'Completed',
        completedAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
      },
    },
    {
      $project: {
        date: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$completedAt',
            timezone: input.timeZone,
          },
        },
        payoutMinor: '$payoutMinor',
      },
    },
    {
      $group: {
        _id: '$date',
        earningsMinor: { $sum: '$payoutMinor' },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ]).exec();

  const dailyMap = new Map<string, { earningsMinor: number; count: number }>();
  let totalEarningsMinor = 0;
  let totalCount = 0;
  for (const row of rows) {
    const earnings = Number(row.earningsMinor ?? 0);
    const count = Number(row.count ?? 0);
    dailyMap.set(row._id, { earningsMinor: earnings, count });
    totalEarningsMinor += earnings;
    totalCount += count;
  }

  return { totalEarningsMinor, totalCount, dailyMap };
}

export async function listCompletedAssignmentsForCourierPage(
  input: ListCourierCompletedAssignmentsInput,
): Promise<ListCourierCompletedAssignmentsResult> {
  const courierObjId =
    typeof input.courierId === 'string' ? new Types.ObjectId(input.courierId) : input.courierId;
  const limit = Math.max(1, Math.min(input.limit, 100));

  const filter: Record<string, unknown> = {
    assignedTo: courierObjId,
    status: 'Completed',
    completedAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
  };

  if (input.cursor) {
    filter['$or'] = [
      { completedAt: { $lt: input.cursor.completedAt } },
      { completedAt: input.cursor.completedAt, _id: { $lt: input.cursor.id } },
    ];
  }

  const rows = await DeliveryAssignmentModel.find(filter)
    .sort({ completedAt: -1, _id: -1 })
    .limit(limit + 1)
    .lean<DeliveryAssignmentRecord[]>()
    .exec();

  const hasMore = rows.length > limit;
  return {
    items: hasMore ? rows.slice(0, limit) : rows,
    hasMore,
  };
}

export async function listAdminCourierEarningsGrouped(
  input: ListAdminCourierEarningsInput,
): Promise<ListAdminCourierEarningsResult> {
  const limit = Math.max(1, Math.min(input.limit, 100));
  const courierObjId =
    input.courierId !== undefined
      ? typeof input.courierId === 'string'
        ? new Types.ObjectId(input.courierId)
        : input.courierId
      : undefined;

  const pipeline: PipelineStage[] = [
    {
      $match: {
        status: 'Completed',
        completedAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
        assignedTo: courierObjId ?? { $ne: null },
      },
    },
    {
      $group: {
        _id: '$assignedTo',
        completedCount: { $sum: 1 },
        earnedMinor: { $sum: '$payoutMinor' },
      },
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'courierDoc',
      },
    },
    {
      $unwind: {
        path: '$courierDoc',
        preserveNullAndEmptyArrays: false,
      },
    },
    {
      $project: {
        _id: 0,
        courierId: '$_id',
        name: '$courierDoc.name',
        nameLower: { $toLower: '$courierDoc.name' },
        completedCount: 1,
        earnedMinor: 1,
      },
    },
  ];

  if (input.cursor) {
    if (input.sort === 'earned_desc' && input.cursor.earnedMinor !== undefined) {
      pipeline.push({
        $match: {
          $or: [
            { earnedMinor: { $lt: input.cursor.earnedMinor } },
            {
              earnedMinor: input.cursor.earnedMinor,
              courierId: { $gt: input.cursor.courierId },
            },
          ],
        },
      });
    } else if (input.sort === 'completed_desc' && input.cursor.completedCount !== undefined) {
      pipeline.push({
        $match: {
          $or: [
            { completedCount: { $lt: input.cursor.completedCount } },
            {
              completedCount: input.cursor.completedCount,
              courierId: { $gt: input.cursor.courierId },
            },
          ],
        },
      });
    } else if (input.sort === 'name_asc' && input.cursor.nameLower !== undefined) {
      pipeline.push({
        $match: {
          $or: [
            { nameLower: { $gt: input.cursor.nameLower } },
            {
              nameLower: input.cursor.nameLower,
              courierId: { $gt: input.cursor.courierId },
            },
          ],
        },
      });
    }
  }

  const sortStage: Record<string, 1 | -1> =
    input.sort === 'completed_desc'
      ? { completedCount: -1, courierId: 1 }
      : input.sort === 'name_asc'
        ? { nameLower: 1, courierId: 1 }
        : { earnedMinor: -1, courierId: 1 };

  pipeline.push({ $sort: sortStage }, { $limit: limit + 1 });

  const rows = await DeliveryAssignmentModel.aggregate<AdminCourierEarningsAggRow>(pipeline).exec();
  const hasMore = rows.length > limit;
  return {
    items: hasMore ? rows.slice(0, limit) : rows,
    hasMore,
  };
}

export async function aggregateOperationalSnapshot(input: {
  onlineCutoff: Date;
}): Promise<OperationalSnapshotAggResult> {
  const [statusRows, lowStockCount, pendingDispatchCount, activeCourierCount] = await Promise.all([
    OrderModel.aggregate<{ _id: OrderStatus; count: number }>([
      {
        $group: {
          _id: '$orderStatus',
          count: { $sum: 1 },
        },
      },
    ]).exec(),
    GroceryItemModel.countDocuments({
      isActive: true,
      $expr: {
        $lte: [{ $subtract: ['$onHand', '$reserved'] }, '$lowStockThreshold'],
      },
    }).exec(),
    OrderModel.countDocuments({
      orderStatus: 'ReadyForPickup',
      deliveryPartnerId: null,
    }).exec(),
    UserModel.countDocuments({
      role: 'delivery',
      status: 'Active',
      emailVerifiedAt: { $ne: null },
      phoneVerifiedAt: { $ne: null },
      isAvailable: true,
      lastSeenAt: { $gte: input.onlineCutoff },
    }).exec(),
  ]);

  const orderCountsByStatus = Object.fromEntries(
    ORDER_STATUSES.map((status) => [status, 0]),
  ) as Record<OrderStatus, number>;

  for (const row of statusRows) {
    if (row._id in orderCountsByStatus) {
      orderCountsByStatus[row._id] = Number(row.count ?? 0);
    }
  }

  return {
    orderCountsByStatus,
    lowStockCount,
    pendingDispatchCount,
    activeCourierCount,
  };
}

export async function explainReportingQueryPlans(input: {
  startUtc: Date;
  endUtcExclusive: Date;
  courierId: Types.ObjectId | string;
}): Promise<{
  ordersDelivered: unknown;
  stripePaid: unknown;
  refundsRefunded: unknown;
  assignmentsCompleted: unknown;
  courierAssignments: unknown;
}> {
  const courierObjId =
    typeof input.courierId === 'string' ? new Types.ObjectId(input.courierId) : input.courierId;

  const [ordersDelivered, stripePaid, refundsRefunded, assignmentsCompleted, courierAssignments] =
    await Promise.all([
      OrderModel.find({
        orderStatus: 'Delivered',
        deliveredAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
      })
        .explain('executionStats')
        .catch(() => null),
      PaymentAttemptModel.find({
        method: 'stripe',
        status: 'Paid',
        paidAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
      })
        .explain('executionStats')
        .catch(() => null),
      RefundModel.find({
        status: 'Refunded',
        refundedAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
      })
        .explain('executionStats')
        .catch(() => null),
      DeliveryAssignmentModel.find({
        status: 'Completed',
        completedAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
      })
        .explain('executionStats')
        .catch(() => null),
      DeliveryAssignmentModel.find({
        assignedTo: courierObjId,
        status: 'Completed',
        completedAt: { $gte: input.startUtc, $lt: input.endUtcExclusive },
      })
        .explain('executionStats')
        .catch(() => null),
    ]);

  return {
    ordersDelivered,
    stripePaid,
    refundsRefunded,
    assignmentsCompleted,
    courierAssignments,
  };
}
