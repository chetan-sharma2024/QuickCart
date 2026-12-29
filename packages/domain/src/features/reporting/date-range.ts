import {
  MAX_REPORTING_RANGE_DAYS,
  REPORT_CALENDAR_DATE_REGEX,
  isValidIanaTimeZone,
} from '@quickcart/contracts';
import { ReportingDomainError } from './errors.js';

export interface ResolvedReportingDateRange {
  fromDate: string;
  toDate: string;
  dayDates: string[];
  startUtc: Date;
  endUtcExclusive: Date;
  timeZone: string;
}

function getZonedDateParts(
  utcDate: Date,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number; second: number } {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = formatter.formatToParts(utcDate);
  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((part) => part.type === type)?.value ?? '0';
    return Number.parseInt(raw, 10);
  };
  let hour = lookup('hour');
  if (hour === 24) {
    hour = 0;
  }
  return {
    year: lookup('year'),
    month: lookup('month'),
    day: lookup('day'),
    hour,
    minute: lookup('minute'),
    second: lookup('second'),
  };
}

export function formatInstantToCalendarDateInTimeZone(utcDate: Date, timeZone: string): string {
  if (!isValidIanaTimeZone(timeZone)) {
    throw new ReportingDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Store time zone configuration is invalid.',
    });
  }
  const parts = getZonedDateParts(utcDate, timeZone);
  const y = String(parts.year).padStart(4, '0');
  const m = String(parts.month).padStart(2, '0');
  const d = String(parts.day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isValidGregorianCalendarDate(calendarDate: string): boolean {
  if (!REPORT_CALENDAR_DATE_REGEX.test(calendarDate)) {
    return false;
  }
  const [yStr = '', mStr = '', dStr = ''] = calendarDate.split('-');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  const day = Number.parseInt(dStr, 10);
  if (!Number.isSafeInteger(year) || !Number.isSafeInteger(month) || !Number.isSafeInteger(day)) {
    return false;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
  );
}

export function addDaysToCalendarDate(calendarDate: string, days: number): string {
  if (!isValidGregorianCalendarDate(calendarDate)) {
    throw new ReportingDomainError({
      httpStatus: 400,
      code: 'DATE_RANGE_INVALID',
      message: 'Calendar date is invalid.',
    });
  }
  const [yStr = '1970', mStr = '01', dStr = '01'] = calendarDate.split('-');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  const day = Number.parseInt(dStr, 10);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

export function calendarDateToUtcEpochDayMs(calendarDate: string): number {
  const [yStr = '1970', mStr = '01', dStr = '01'] = calendarDate.split('-');
  return Date.UTC(
    Number.parseInt(yStr, 10),
    Number.parseInt(mStr, 10) - 1,
    Number.parseInt(dStr, 10),
  );
}

export function resolveReportingLocalMidnightUtc(calendarDate: string, timeZone: string): Date {
  if (!isValidIanaTimeZone(timeZone)) {
    throw new ReportingDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Store time zone configuration is invalid.',
    });
  }
  if (!isValidGregorianCalendarDate(calendarDate)) {
    throw new ReportingDomainError({
      httpStatus: 400,
      code: 'DATE_RANGE_INVALID',
      message: `Invalid calendar date "${calendarDate}".`,
    });
  }

  const [yStr = '1970', mStr = '01', dStr = '01'] = calendarDate.split('-');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  const day = Number.parseInt(dStr, 10);

  const utcGuessMs = Date.UTC(year, month - 1, day, 0, 0, 0);
  let candidate = new Date(utcGuessMs);

  // Two passes resolve DST spring-forward/fall-back and fractional offsets (e.g., +05:30).
  for (let pass = 0; pass < 2; pass++) {
    const actual = getZonedDateParts(candidate, timeZone);
    const actualAsUtcMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
    );
    const diffMs = actualAsUtcMs - utcGuessMs;
    candidate = new Date(candidate.getTime() - diffMs);
  }

  return candidate;
}

export function buildContinuousCalendarDates(fromDate: string, toDate: string): string[] {
  const startMs = calendarDateToUtcEpochDayMs(fromDate);
  const endMs = calendarDateToUtcEpochDayMs(toDate);
  const dates: string[] = [];
  for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
    dates.push(new Date(ms).toISOString().slice(0, 10));
  }
  return dates;
}

export function resolveReportingDateRange(input: {
  from?: string;
  to?: string;
  timeZone: string;
  now?: Date;
}): ResolvedReportingDateRange {
  const now = input.now ?? new Date();
  const todayInStoreTz = formatInstantToCalendarDateInTimeZone(now, input.timeZone);
  const fromDate = input.from ?? todayInStoreTz;
  const toDate = input.to ?? todayInStoreTz;

  if (!isValidGregorianCalendarDate(fromDate)) {
    throw new ReportingDomainError({
      httpStatus: 400,
      code: 'DATE_RANGE_INVALID',
      message: `Start date "${fromDate}" is not a valid YYYY-MM-DD calendar date.`,
      details: [
        {
          field: 'from',
          code: 'DATE_RANGE_INVALID',
          message: 'Provide a valid calendar date in YYYY-MM-DD format.',
        },
      ],
    });
  }

  if (!isValidGregorianCalendarDate(toDate)) {
    throw new ReportingDomainError({
      httpStatus: 400,
      code: 'DATE_RANGE_INVALID',
      message: `End date "${toDate}" is not a valid YYYY-MM-DD calendar date.`,
      details: [
        {
          field: 'to',
          code: 'DATE_RANGE_INVALID',
          message: 'Provide a valid calendar date in YYYY-MM-DD format.',
        },
      ],
    });
  }

  const fromMs = calendarDateToUtcEpochDayMs(fromDate);
  const toMs = calendarDateToUtcEpochDayMs(toDate);
  if (fromMs > toMs) {
    throw new ReportingDomainError({
      httpStatus: 400,
      code: 'DATE_RANGE_INVALID',
      message: '"from" date must be earlier than or equal to "to" date.',
      details: [
        {
          field: 'from',
          code: 'DATE_RANGE_INVALID',
          message: 'Start date cannot be after end date.',
        },
      ],
    });
  }

  const dayCount = Math.floor((toMs - fromMs) / 86_400_000) + 1;
  if (dayCount > MAX_REPORTING_RANGE_DAYS) {
    throw new ReportingDomainError({
      httpStatus: 400,
      code: 'DATE_RANGE_INVALID',
      message: `Reporting range cannot exceed ${MAX_REPORTING_RANGE_DAYS} days.`,
      details: [
        {
          field: 'to',
          code: 'DATE_RANGE_INVALID',
          message: `Select a window of ${MAX_REPORTING_RANGE_DAYS} days or fewer.`,
        },
      ],
    });
  }

  const startUtc = resolveReportingLocalMidnightUtc(fromDate, input.timeZone);
  const exclusiveToCalendar = addDaysToCalendarDate(toDate, 1);
  const endUtcExclusive = resolveReportingLocalMidnightUtc(exclusiveToCalendar, input.timeZone);
  const dayDates = buildContinuousCalendarDates(fromDate, toDate);

  return {
    fromDate,
    toDate,
    dayDates,
    startUtc,
    endUtcExclusive,
    timeZone: input.timeZone,
  };
}
