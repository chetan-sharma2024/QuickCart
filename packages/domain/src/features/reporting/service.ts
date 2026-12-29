import {
  AdminCourierEarningsQuerySchema,
  AdminDashboardQuerySchema,
  CourierEarningsQuerySchema,
  ObjectIdSchema,
  type AdminCourierEarningsRow,
  type AdminDashboardReportDto,
  type CourierEarningsReportDto,
  type PaginationMeta,
} from '@quickcart/contracts';
import {
  aggregateCodCollections,
  aggregateCompletedGrossSales,
  aggregateConfirmedRefunds,
  aggregateCourierEarnedTotals,
  aggregateOnlineReceipts,
  aggregateOperationalSnapshot,
  findUserByIdLean,
  listAdminCourierEarningsGrouped,
  listCompletedAssignmentsForCourierPage,
  type UserRecord,
} from '@quickcart/persistence';
import { resolveStoreDisplayConfig } from '../catalog/actor.js';
import { toAssignmentDetailDto } from '../dispatch/dto.js';
import { DEFAULT_HEARTBEAT_CUTOFF_SECONDS } from '../dispatch/service.js';
import {
  computeReportingFilterDigest,
  decodeAdminCourierEarningsCursor,
  decodeCourierHistoryCursor,
  encodeAdminCourierEarningsCursor,
  encodeCourierHistoryCursor,
} from './cursor.js';
import { resolveReportingDateRange } from './date-range.js';
import {
  buildAdminDashboardReportDto,
  buildCourierEarningsReportDto,
  toAdminCourierEarningsRowDto,
} from './dto.js';
import { ReportingDomainError } from './errors.js';
import { assertActiveReportingActor } from './rules.js';

export interface ReportingServiceContext {
  now?: Date;
  heartbeatCutoffSeconds?: number;
}

async function loadActiveReportingActor(
  userId: string,
  requiredRole: 'admin' | 'delivery',
): Promise<UserRecord> {
  const parsedId = ObjectIdSchema.safeParse(userId);
  if (!parsedId.success) {
    throw new ReportingDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  const user = await findUserByIdLean(parsedId.data);
  assertActiveReportingActor(user, requiredRole);
  return user;
}

function throwQueryValidationError(
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): never {
  const isDateIssue = issues.some((issue) => issue.path[0] === 'from' || issue.path[0] === 'to');
  const code = isDateIssue ? 'DATE_RANGE_INVALID' : 'FILTER_INVALID';
  throw new ReportingDomainError({
    httpStatus: 400,
    code,
    message: isDateIssue
      ? 'Reporting date range query parameters are invalid.'
      : 'Reporting query parameters are invalid.',
    details: issues.map((issue) => ({
      field: issue.path.map(String).join('.'),
      code,
      message: issue.message,
    })),
  });
}

/**
 * API-069 GET /api/delivery/earnings
 */
export async function getCourierEarningsReportService(
  courierId: string,
  rawQuery: unknown,
  ctx: ReportingServiceContext = {},
): Promise<{ report: CourierEarningsReportDto; meta: PaginationMeta }> {
  const courier = await loadActiveReportingActor(courierId, 'delivery');
  const parsedQuery = CourierEarningsQuerySchema.safeParse(rawQuery ?? {});
  if (!parsedQuery.success) {
    throwQueryValidationError(parsedQuery.error.issues);
  }
  const query = parsedQuery.data;

  const store = await resolveStoreDisplayConfig();
  const range = resolveReportingDateRange({
    from: query.from,
    to: query.to,
    timeZone: store.timeZone,
    now: ctx.now,
  });

  const filterDigest = computeReportingFilterDigest({
    courierId: courier._id.toHexString(),
    fromDate: range.fromDate,
    toDate: range.toDate,
    sort: query.sort,
    limit: query.limit,
  });

  const cursor = query.cursor ? decodeCourierHistoryCursor(query.cursor, filterDigest) : undefined;

  const [totalsAgg, historyPage] = await Promise.all([
    aggregateCourierEarnedTotals({
      courierId: courier._id,
      startUtc: range.startUtc,
      endUtcExclusive: range.endUtcExclusive,
      timeZone: range.timeZone,
    }),
    listCompletedAssignmentsForCourierPage({
      courierId: courier._id,
      startUtc: range.startUtc,
      endUtcExclusive: range.endUtcExclusive,
      limit: query.limit,
      cursor,
    }),
  ]);

  const lastItem = historyPage.items[historyPage.items.length - 1];
  const nextCursor =
    historyPage.hasMore && lastItem?.completedAt
      ? encodeCourierHistoryCursor(
          { completedAt: lastItem.completedAt, id: lastItem._id },
          filterDigest,
        )
      : null;

  const historyDtos = historyPage.items.map((assignment) =>
    toAssignmentDetailDto(assignment, courier.name),
  );

  return {
    report: buildCourierEarningsReportDto({
      currency: store.currency,
      timeZone: range.timeZone,
      completedCount: totalsAgg.totalCount,
      totalEarningsMinor: totalsAgg.totalEarningsMinor,
      dayDates: range.dayDates,
      dailyMap: totalsAgg.dailyMap,
      history: historyDtos,
    }),
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

/**
 * API-077 GET /api/admin/dashboard
 */
export async function getAdminDashboardReportService(
  adminId: string,
  rawQuery: unknown,
  ctx: ReportingServiceContext = {},
): Promise<AdminDashboardReportDto> {
  await loadActiveReportingActor(adminId, 'admin');
  const parsedQuery = AdminDashboardQuerySchema.safeParse(rawQuery ?? {});
  if (!parsedQuery.success) {
    throwQueryValidationError(parsedQuery.error.issues);
  }
  const query = parsedQuery.data;

  const store = await resolveStoreDisplayConfig();
  const now = ctx.now ?? new Date();
  const range = resolveReportingDateRange({
    from: query.from,
    to: query.to,
    timeZone: store.timeZone,
    now,
  });

  const heartbeatSeconds = ctx.heartbeatCutoffSeconds ?? DEFAULT_HEARTBEAT_CUTOFF_SECONDS;
  const onlineCutoff = new Date(now.getTime() - heartbeatSeconds * 1000);
  const windowInput = {
    startUtc: range.startUtc,
    endUtcExclusive: range.endUtcExclusive,
    timeZone: range.timeZone,
  };

  const [grossAgg, onlineAgg, codAgg, refundsAgg, courierAgg, operational] = await Promise.all([
    aggregateCompletedGrossSales(windowInput),
    aggregateOnlineReceipts(windowInput),
    aggregateCodCollections(windowInput),
    aggregateConfirmedRefunds(windowInput),
    aggregateCourierEarnedTotals(windowInput),
    aggregateOperationalSnapshot({ onlineCutoff }),
  ]);

  return buildAdminDashboardReportDto({
    currency: store.currency,
    timeZone: range.timeZone,
    dayDates: range.dayDates,
    orderCountsByStatus: operational.orderCountsByStatus,
    completedGrossMinor: grossAgg.totalGrossMinor,
    onlineReceiptsMinor: onlineAgg.totalMinor,
    codCollectedMinor: codAgg.totalMinor,
    refundsMinor: refundsAgg.totalMinor,
    courierEarnedMinor: courierAgg.totalEarningsMinor,
    lowStockCount: operational.lowStockCount,
    pendingDispatchCount: operational.pendingDispatchCount,
    activeCourierCount: operational.activeCourierCount,
    grossDailyMap: grossAgg.dailyMap,
    onlineDailyMap: onlineAgg.dailyMap,
    codDailyMap: codAgg.dailyMap,
    refundsDailyMap: refundsAgg.dailyMap,
  });
}

/**
 * API-078 GET /api/admin/courier-earnings
 */
export async function listAdminCourierEarningsService(
  adminId: string,
  rawQuery: unknown,
  ctx: ReportingServiceContext = {},
): Promise<{ items: AdminCourierEarningsRow[]; meta: PaginationMeta }> {
  await loadActiveReportingActor(adminId, 'admin');
  const parsedQuery = AdminCourierEarningsQuerySchema.safeParse(rawQuery ?? {});
  if (!parsedQuery.success) {
    throwQueryValidationError(parsedQuery.error.issues);
  }
  const query = parsedQuery.data;

  const store = await resolveStoreDisplayConfig();
  const range = resolveReportingDateRange({
    from: query.from,
    to: query.to,
    timeZone: store.timeZone,
    now: ctx.now,
  });

  const filterDigest = computeReportingFilterDigest({
    courierId: query.courierId ?? null,
    fromDate: range.fromDate,
    toDate: range.toDate,
    sort: query.sort,
    limit: query.limit,
  });

  const cursor = query.cursor
    ? decodeAdminCourierEarningsCursor(query.cursor, query.sort, filterDigest)
    : undefined;

  const result = await listAdminCourierEarningsGrouped({
    startUtc: range.startUtc,
    endUtcExclusive: range.endUtcExclusive,
    courierId: query.courierId,
    limit: query.limit,
    sort: query.sort,
    cursor,
  });

  const lastRow = result.items[result.items.length - 1];
  const nextCursor =
    result.hasMore && lastRow
      ? encodeAdminCourierEarningsCursor(lastRow, query.sort, filterDigest)
      : null;

  return {
    items: result.items.map((row) => toAdminCourierEarningsRowDto(row, store.currency)),
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}
