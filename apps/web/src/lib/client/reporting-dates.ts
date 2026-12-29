import type { AdminDailyFinancialPoint, DailyCourierEarningsPoint } from '@quickcart/contracts';

const CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function getTodayDateInTimeZone(timeZone: string, now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
    const m = parts.find((p) => p.type === 'month')?.value ?? '01';
    const d = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${y}-${m}-${d}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function shiftCalendarDate(calendarDate: string, deltaDays: number): string {
  if (!CALENDAR_DATE_REGEX.test(calendarDate)) {
    return calendarDate;
  }
  const [yStr = '1970', mStr = '01', dStr = '01'] = calendarDate.split('-');
  const dt = new Date(
    Date.UTC(
      Number.parseInt(yStr, 10),
      Number.parseInt(mStr, 10) - 1,
      Number.parseInt(dStr, 10) + deltaDays,
    ),
  );
  return dt.toISOString().slice(0, 10);
}

export function validateClientDateRange(from: string, to: string): string | null {
  if (!CALENDAR_DATE_REGEX.test(from) || !CALENDAR_DATE_REGEX.test(to)) {
    return 'Select both start and end dates in YYYY-MM-DD format.';
  }
  const [fy = '1970', fm = '01', fd = '01'] = from.split('-');
  const [ty = '1970', tm = '01', td = '01'] = to.split('-');
  const fromMs = Date.UTC(
    Number.parseInt(fy, 10),
    Number.parseInt(fm, 10) - 1,
    Number.parseInt(fd, 10),
  );
  const toMs = Date.UTC(
    Number.parseInt(ty, 10),
    Number.parseInt(tm, 10) - 1,
    Number.parseInt(td, 10),
  );
  if (fromMs > toMs) {
    return 'Start date must be earlier than or equal to end date.';
  }
  const dayCount = Math.floor((toMs - fromMs) / 86_400_000) + 1;
  if (dayCount > 90) {
    return 'Date range cannot exceed 90 days.';
  }
  return null;
}

export function resolveIsoWeekStart(calendarDate: string): string {
  const [yStr = '1970', mStr = '01', dStr = '01'] = calendarDate.split('-');
  const dt = new Date(
    Date.UTC(Number.parseInt(yStr, 10), Number.parseInt(mStr, 10) - 1, Number.parseInt(dStr, 10)),
  );
  const utcDay = dt.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = utcDay === 0 ? -6 : 1 - utcDay;
  dt.setUTCDate(dt.getUTCDate() + diffToMonday);
  return dt.toISOString().slice(0, 10);
}

export interface AdminChartBucket {
  label: string;
  rangeKey: string;
  completedGrossMinor: number;
  netReceiptsMinor: number;
  orderCount: number;
}

export function groupAdminDailySeries(
  daily: readonly AdminDailyFinancialPoint[],
  granularity: 'daily' | 'weekly',
): AdminChartBucket[] {
  if (granularity === 'daily') {
    return daily.map((pt) => ({
      label: pt.date.slice(5),
      rangeKey: pt.date,
      completedGrossMinor: pt.completedGrossMinor,
      netReceiptsMinor: pt.netReceiptsMinor,
      orderCount: pt.orderCount,
    }));
  }

  const buckets = new Map<string, AdminChartBucket>();
  for (const pt of daily) {
    const weekStart = resolveIsoWeekStart(pt.date);
    const existing = buckets.get(weekStart);
    if (existing) {
      existing.completedGrossMinor += pt.completedGrossMinor;
      existing.netReceiptsMinor += pt.netReceiptsMinor;
      existing.orderCount += pt.orderCount;
    } else {
      buckets.set(weekStart, {
        label: `Wk ${weekStart.slice(5)}`,
        rangeKey: `Week of ${weekStart}`,
        completedGrossMinor: pt.completedGrossMinor,
        netReceiptsMinor: pt.netReceiptsMinor,
        orderCount: pt.orderCount,
      });
    }
  }
  return Array.from(buckets.values());
}

export interface CourierChartBucket {
  label: string;
  rangeKey: string;
  earningsMinor: number;
  count: number;
}

export function groupCourierDailySeries(
  daily: readonly DailyCourierEarningsPoint[],
  granularity: 'daily' | 'weekly',
): CourierChartBucket[] {
  if (granularity === 'daily') {
    return daily.map((pt) => ({
      label: pt.date.slice(5),
      rangeKey: pt.date,
      earningsMinor: pt.earningsMinor,
      count: pt.count,
    }));
  }

  const buckets = new Map<string, CourierChartBucket>();
  for (const pt of daily) {
    const weekStart = resolveIsoWeekStart(pt.date);
    const existing = buckets.get(weekStart);
    if (existing) {
      existing.earningsMinor += pt.earningsMinor;
      existing.count += pt.count;
    } else {
      buckets.set(weekStart, {
        label: `Wk ${weekStart.slice(5)}`,
        rangeKey: `Week of ${weekStart}`,
        earningsMinor: pt.earningsMinor,
        count: pt.count,
      });
    }
  }
  return Array.from(buckets.values());
}
