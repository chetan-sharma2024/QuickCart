export { ReportingDomainError } from './errors.js';

export {
  computeReportingFilterDigest,
  decodeAdminCourierEarningsCursor,
  decodeCourierHistoryCursor,
  encodeAdminCourierEarningsCursor,
  encodeCourierHistoryCursor,
} from './cursor.js';

export {
  addDaysToCalendarDate,
  buildContinuousCalendarDates,
  calendarDateToUtcEpochDayMs,
  formatInstantToCalendarDateInTimeZone,
  isValidGregorianCalendarDate,
  resolveReportingDateRange,
  resolveReportingLocalMidnightUtc,
  type ResolvedReportingDateRange,
} from './date-range.js';

export {
  buildAdminDashboardReportDto,
  buildCourierEarningsReportDto,
  toAdminCourierEarningsRowDto,
} from './dto.js';

export {
  assertActiveReportingActor,
  computeNetReceiptsMinor,
  type ReportingActorSnapshot,
} from './rules.js';

export {
  getAdminDashboardReportService,
  getCourierEarningsReportService,
  listAdminCourierEarningsService,
  type ReportingServiceContext,
} from './service.js';
