import { z } from 'zod';
import { AssignmentDetailDtoSchema } from './dispatch.js';
import { ORDER_STATUSES, type OrderStatus } from './enums.js';
import { CurrencyCodeSchema, TimeZoneSchema } from './persistence.js';
import { ObjectIdSchema, trimmedStringSchema } from './primitives.js';

export const REPORT_CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_REPORTING_RANGE_DAYS = 90;

export const COURIER_EARNINGS_SORTS = [
  'completed_desc',
  '-completedAt',
  'earned_desc',
  'name_asc',
] as const;
export const CourierEarningsSortSchema = z.enum(COURIER_EARNINGS_SORTS);
export type CourierEarningsSort = z.infer<typeof CourierEarningsSortSchema>;

export const COURIER_HISTORY_SORTS = ['completed_desc', '-completedAt'] as const;
export const CourierHistorySortSchema = z.enum(COURIER_HISTORY_SORTS);
export type CourierHistorySort = z.infer<typeof CourierHistorySortSchema>;

export const ADMIN_COURIER_EARNINGS_SORTS = ['earned_desc', 'completed_desc', 'name_asc'] as const;
export const AdminCourierEarningsSortSchema = z.enum(ADMIN_COURIER_EARNINGS_SORTS);
export type AdminCourierEarningsSort = z.infer<typeof AdminCourierEarningsSortSchema>;

export const ReportCalendarDateSchema = z
  .string()
  .trim()
  .regex(REPORT_CALENDAR_DATE_REGEX, 'Date must be formatted as YYYY-MM-DD');

export const ReportingDateRangeQuerySchema = z.strictObject({
  from: ReportCalendarDateSchema.optional(),
  to: ReportCalendarDateSchema.optional(),
});
export type ReportingDateRangeQuery = z.infer<typeof ReportingDateRangeQuerySchema>;

export const CourierEarningsQuerySchema = z.strictObject({
  from: ReportCalendarDateSchema.optional(),
  to: ReportCalendarDateSchema.optional(),
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: CourierHistorySortSchema.default('completed_desc'),
});
export type CourierEarningsQuery = z.infer<typeof CourierEarningsQuerySchema>;

export const AdminDashboardQuerySchema = ReportingDateRangeQuerySchema;
export type AdminDashboardQuery = z.infer<typeof AdminDashboardQuerySchema>;

export const AdminCourierEarningsQuerySchema = z.strictObject({
  courierId: ObjectIdSchema.optional(),
  from: ReportCalendarDateSchema.optional(),
  to: ReportCalendarDateSchema.optional(),
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: AdminCourierEarningsSortSchema.default('earned_desc'),
});
export type AdminCourierEarningsQuery = z.infer<typeof AdminCourierEarningsQuerySchema>;

export const DailyCourierEarningsPointSchema = z.strictObject({
  date: ReportCalendarDateSchema,
  count: z.number().int().min(0),
  earningsMinor: z.number().int().min(0),
});
export type DailyCourierEarningsPoint = z.infer<typeof DailyCourierEarningsPointSchema>;

export const CourierEarningsReportDtoSchema = z.strictObject({
  currency: CurrencyCodeSchema,
  timeZone: TimeZoneSchema,
  completedCount: z.number().int().min(0),
  totalEarningsMinor: z.number().int().min(0),
  daily: z.array(DailyCourierEarningsPointSchema),
  history: z.array(AssignmentDetailDtoSchema),
});
export type CourierEarningsReportDto = z.infer<typeof CourierEarningsReportDtoSchema>;

export const OrderCountsByStatusSchema = z.strictObject(
  Object.fromEntries(ORDER_STATUSES.map((status) => [status, z.number().int().min(0)])) as Record<
    OrderStatus,
    z.ZodNumber
  >,
);
export type OrderCountsByStatus = z.infer<typeof OrderCountsByStatusSchema>;

export const AdminDailyFinancialPointSchema = z.strictObject({
  date: ReportCalendarDateSchema,
  completedGrossMinor: z.number().int().min(0),
  netReceiptsMinor: z.number().int().safe(),
  orderCount: z.number().int().min(0),
});
export type AdminDailyFinancialPoint = z.infer<typeof AdminDailyFinancialPointSchema>;

/**
 * Strict API-077 Admin Dashboard DTO (ASD §22, DSS §24).
 * Net receipts may be negative if refunds exceed gross receipts in a period.
 * Contains zero undocumented fields.
 */
export const AdminDashboardReportDtoSchema = z.strictObject({
  currency: CurrencyCodeSchema,
  timeZone: TimeZoneSchema,
  orderCountsByStatus: OrderCountsByStatusSchema,
  completedGrossMinor: z.number().int().min(0),
  onlineReceiptsMinor: z.number().int().min(0),
  codCollectedMinor: z.number().int().min(0),
  refundsMinor: z.number().int().min(0),
  netReceiptsMinor: z.number().int().safe(),
  courierEarnedMinor: z.number().int().min(0),
  lowStockCount: z.number().int().min(0),
  pendingDispatchCount: z.number().int().min(0),
  activeCourierCount: z.number().int().min(0),
  daily: z.array(AdminDailyFinancialPointSchema),
});
export type AdminDashboardReportDto = z.infer<typeof AdminDashboardReportDtoSchema>;

export const AdminCourierEarningsRowSchema = z.strictObject({
  courierId: ObjectIdSchema,
  name: trimmedStringSchema(1, 80, 'Courier name'),
  completedCount: z.number().int().min(0),
  earnedMinor: z.number().int().min(0),
  currency: CurrencyCodeSchema,
});
export type AdminCourierEarningsRow = z.infer<typeof AdminCourierEarningsRowSchema>;
