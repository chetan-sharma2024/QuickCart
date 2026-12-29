import { isValidIanaTimeZone, type StockStatus } from '@quickcart/contracts';
import { CatalogDomainError } from './errors.js';

export function computeAvailableStock(onHand: number, reserved: number): number {
  return Math.max(0, onHand - reserved);
}

export function deriveStockStatus(
  available: number,
  isActive: boolean,
  isSellable: boolean,
): StockStatus {
  return isActive && isSellable && available > 0 ? 'in_stock' : 'out_of_stock';
}

export function deriveIsLowStock(available: number, lowStockThreshold: number): boolean {
  return available <= lowStockThreshold;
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

/**
 * Resolves the exact UTC instant for `YYYY-MM-DD 00:00:00` in an arbitrary IANA time zone
 * (DSS §24). Accounts for fractional and DST-varying offsets accurately.
 */
export function resolveLocalMidnightUtc(calendarDate: string, timeZone: string): Date {
  if (!isValidIanaTimeZone(timeZone)) {
    throw new CatalogDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Store time zone configuration is invalid.',
    });
  }

  const [yStr = '1970', mStr = '01', dStr = '01'] = calendarDate.split('-');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  const day = Number.parseInt(dStr, 10);

  const utcGuessMs = Date.UTC(year, month - 1, day, 0, 0, 0);
  let candidate = new Date(utcGuessMs);

  // Two-pass convergence resolves DST boundaries accurately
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

function nextCalendarDay(calendarDate: string): string {
  const parsed = new Date(`${calendarDate}T00:00:00.000Z`);
  const next = new Date(parsed.getTime() + 86_400_000);
  return next.toISOString().slice(0, 10);
}

/**
 * Converts optional `from` and `to` calendar dates in the store's IANA time zone into
 * half-open `[startUtc, endUtc)` bounds (`endUtc` is exclusive next local midnight).
 */
export function convertCalendarDateRangeToUtcBounds(
  from: string | undefined,
  to: string | undefined,
  timeZone: string,
): { startUtc?: Date; endUtc?: Date } {
  if (from && to && from > to) {
    throw new CatalogDomainError({
      httpStatus: 400,
      code: 'DATE_RANGE_INVALID',
      message: '"from" date must be earlier than or equal to "to" date.',
      details: [
        {
          field: 'from',
          code: 'DATE_RANGE_INVALID',
          message: 'Start date cannot be later than end date.',
        },
      ],
    });
  }

  return {
    ...(from ? { startUtc: resolveLocalMidnightUtc(from, timeZone) } : {}),
    ...(to ? { endUtc: resolveLocalMidnightUtc(nextCalendarDay(to), timeZone) } : {}),
  };
}
