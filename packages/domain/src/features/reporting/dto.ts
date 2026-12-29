import {
  AdminCourierEarningsRowSchema,
  AdminDashboardReportDtoSchema,
  CourierEarningsReportDtoSchema,
  type AdminCourierEarningsRow,
  type AdminDashboardReportDto,
  type AssignmentDetailDto,
  type CourierEarningsReportDto,
  type OrderStatus,
} from '@quickcart/contracts';
import type { AdminCourierEarningsAggRow } from '@quickcart/persistence';
import { computeNetReceiptsMinor } from './rules.js';

export function buildCourierEarningsReportDto(input: {
  currency: string;
  timeZone: string;
  completedCount: number;
  totalEarningsMinor: number;
  dayDates: readonly string[];
  dailyMap: ReadonlyMap<string, { earningsMinor: number; count: number }>;
  history: AssignmentDetailDto[];
}): CourierEarningsReportDto {
  const daily = input.dayDates.map((date) => {
    const point = input.dailyMap.get(date);
    return {
      date,
      count: point?.count ?? 0,
      earningsMinor: point?.earningsMinor ?? 0,
    };
  });

  return CourierEarningsReportDtoSchema.parse({
    currency: input.currency,
    timeZone: input.timeZone,
    completedCount: input.completedCount,
    totalEarningsMinor: input.totalEarningsMinor,
    daily,
    history: input.history,
  });
}

export function buildAdminDashboardReportDto(input: {
  currency: string;
  timeZone: string;
  dayDates: readonly string[];
  orderCountsByStatus: Record<OrderStatus, number>;
  completedGrossMinor: number;
  onlineReceiptsMinor: number;
  codCollectedMinor: number;
  refundsMinor: number;
  courierEarnedMinor: number;
  lowStockCount: number;
  pendingDispatchCount: number;
  activeCourierCount: number;
  grossDailyMap: ReadonlyMap<string, { grossMinor: number; orderCount: number }>;
  onlineDailyMap: ReadonlyMap<string, number>;
  codDailyMap: ReadonlyMap<string, number>;
  refundsDailyMap: ReadonlyMap<string, number>;
}): AdminDashboardReportDto {
  const netReceiptsMinor = computeNetReceiptsMinor({
    onlineReceiptsMinor: input.onlineReceiptsMinor,
    codCollectedMinor: input.codCollectedMinor,
    refundsMinor: input.refundsMinor,
  });

  const daily = input.dayDates.map((date) => {
    const grossEntry = input.grossDailyMap.get(date);
    const onlineMinor = input.onlineDailyMap.get(date) ?? 0;
    const codMinor = input.codDailyMap.get(date) ?? 0;
    const refundMinor = input.refundsDailyMap.get(date) ?? 0;
    return {
      date,
      completedGrossMinor: grossEntry?.grossMinor ?? 0,
      netReceiptsMinor: computeNetReceiptsMinor({
        onlineReceiptsMinor: onlineMinor,
        codCollectedMinor: codMinor,
        refundsMinor: refundMinor,
      }),
      orderCount: grossEntry?.orderCount ?? 0,
    };
  });

  return AdminDashboardReportDtoSchema.parse({
    currency: input.currency,
    timeZone: input.timeZone,
    orderCountsByStatus: input.orderCountsByStatus,
    completedGrossMinor: input.completedGrossMinor,
    onlineReceiptsMinor: input.onlineReceiptsMinor,
    codCollectedMinor: input.codCollectedMinor,
    refundsMinor: input.refundsMinor,
    netReceiptsMinor,
    courierEarnedMinor: input.courierEarnedMinor,
    lowStockCount: input.lowStockCount,
    pendingDispatchCount: input.pendingDispatchCount,
    activeCourierCount: input.activeCourierCount,
    daily,
  });
}

export function toAdminCourierEarningsRowDto(
  row: AdminCourierEarningsAggRow,
  currency: string,
): AdminCourierEarningsRow {
  return AdminCourierEarningsRowSchema.parse({
    courierId: row.courierId.toHexString(),
    name: row.name,
    completedCount: row.completedCount,
    earnedMinor: row.earnedMinor,
    currency,
  });
}
