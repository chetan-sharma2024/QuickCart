import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  AdminDashboardReportDtoSchema,
  ORDER_STATUSES,
  type OrderStatus,
} from '@quickcart/contracts';
import {
  ReportingDomainError,
  buildAdminDashboardReportDto,
  buildCourierEarningsReportDto,
  computeReportingFilterDigest,
  decodeAdminCourierEarningsCursor,
  decodeCourierHistoryCursor,
  encodeAdminCourierEarningsCursor,
  encodeCourierHistoryCursor,
  resolveReportingDateRange,
} from '@quickcart/domain';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

function emptyOrderCounts(): Record<OrderStatus, number> {
  return Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0])) as Record<OrderStatus, number>;
}

describe('Stage 15 Reporting timezone windows, financial math, DTO strictness & keyset cursors', () => {
  it('computes exact UTC bounds for Asia/Kolkata (+05:30) and US DST transitions', () => {
    const istSingleDay = resolveReportingDateRange({
      from: '2026-12-13',
      to: '2026-12-13',
      timeZone: 'Asia/Kolkata',
    });
    expect(istSingleDay.startUtc.toISOString()).toBe('2026-12-12T18:30:00.000Z');
    expect(istSingleDay.endUtcExclusive.toISOString()).toBe('2026-12-13T18:30:00.000Z');
    expect(istSingleDay.dayDates).toEqual(['2026-12-13']);

    // Default missing endpoints to store's "today"
    const istDefault = resolveReportingDateRange({
      timeZone: 'Asia/Kolkata',
      now: new Date('2026-12-13T19:00:00.000Z'), // 00:30 IST on 2026-12-14
    });
    expect(istDefault.fromDate).toBe('2026-12-14');
    expect(istDefault.toDate).toBe('2026-12-14');

    // US Eastern spring-forward day (2026-03-08 has 23 hours)
    const dstSpring = resolveReportingDateRange({
      from: '2026-03-08',
      to: '2026-03-08',
      timeZone: 'America/New_York',
    });
    expect(dstSpring.endUtcExclusive.getTime() - dstSpring.startUtc.getTime()).toBe(23 * 3_600_000);

    // US Eastern fall-back day (2026-11-01 has 25 hours)
    const dstFall = resolveReportingDateRange({
      from: '2026-11-01',
      to: '2026-11-01',
      timeZone: 'America/New_York',
    });
    expect(dstFall.endUtcExclusive.getTime() - dstFall.startUtc.getTime()).toBe(25 * 3_600_000);
  });

  it('rejects invalid calendar dates, reversed bounds, and ranges > 90 days with 400 DATE_RANGE_INVALID', () => {
    for (const invalidInput of [
      { from: '2026-02-30', to: '2026-03-01', timeZone: 'Asia/Kolkata' },
      { from: '2026-12-15', to: '2026-12-10', timeZone: 'Asia/Kolkata' },
      { from: '2026-09-01', to: '2026-11-30', timeZone: 'Asia/Kolkata' }, // 91 days inclusive
    ]) {
      try {
        resolveReportingDateRange(invalidInput);
        expect.fail('Expected DATE_RANGE_INVALID error');
      } catch (err) {
        expect(err).toBeInstanceOf(ReportingDomainError);
        expect((err as ReportingDomainError).httpStatus).toBe(400);
        expect((err as ReportingDomainError).code).toBe('DATE_RANGE_INVALID');
      }
    }

    // Exactly 90 days inclusive succeeds cleanly
    const maxAllowed = resolveReportingDateRange({
      from: '2026-09-02',
      to: '2026-11-30',
      timeZone: 'Asia/Kolkata',
    });
    expect(maxAllowed.dayDates).toHaveLength(90);
  });

  it('calculates AdminDashboardReportDto net receipts accurately including negative refund-heavy periods', () => {
    const counts = emptyOrderCounts();
    counts.Delivered = 4;
    counts.ReadyForPickup = 2;

    const dto = buildAdminDashboardReportDto({
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      dayDates: ['2026-12-11', '2026-12-12', '2026-12-13'],
      orderCountsByStatus: counts,
      completedGrossMinor: 95000,
      onlineReceiptsMinor: 25000,
      codCollectedMinor: 10000,
      refundsMinor: 60000,
      courierEarnedMinor: 9000,
      lowStockCount: 3,
      pendingDispatchCount: 2,
      activeCourierCount: 5,
      grossDailyMap: new Map([['2026-12-11', { grossMinor: 95000, orderCount: 2 }]]),
      onlineDailyMap: new Map([['2026-12-11', 25000]]),
      codDailyMap: new Map([['2026-12-13', 10000]]),
      refundsDailyMap: new Map([['2026-12-12', 60000]]),
    });

    // Net receipts: 25000 + 10000 - 60000 = -25000
    expect(dto.netReceiptsMinor).toBe(-25000);
    expect(dto.daily).toEqual([
      {
        date: '2026-12-11',
        completedGrossMinor: 95000,
        netReceiptsMinor: 25000,
        orderCount: 2,
      },
      {
        date: '2026-12-12',
        completedGrossMinor: 0,
        netReceiptsMinor: -60000,
        orderCount: 0,
      },
      {
        date: '2026-12-13',
        completedGrossMinor: 0,
        netReceiptsMinor: 10000,
        orderCount: 0,
      },
    ]);

    expect(
      AdminDashboardReportDtoSchema.safeParse({
        ...dto,
        undocumentedPayoutField: true,
      }).success,
    ).toBe(false);
  });

  it('zero-fills CourierEarningsReportDto daily series and validates sort-bound cursors', () => {
    const courierDto = buildCourierEarningsReportDto({
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      completedCount: 2,
      totalEarningsMinor: 9500,
      dayDates: ['2026-12-12', '2026-12-13'],
      dailyMap: new Map([['2026-12-12', { count: 2, earningsMinor: 9500 }]]),
      history: [],
    });

    expect(courierDto.daily).toEqual([
      { date: '2026-12-12', count: 2, earningsMinor: 9500 },
      { date: '2026-12-13', count: 0, earningsMinor: 0 },
    ]);

    const courierId = makeObjectId(6001);
    const assignmentId = makeObjectId(6002);
    const filterHash = computeReportingFilterDigest({
      fromDate: '2026-12-01',
      sort: 'completed_desc',
    });

    const historyCursor = encodeCourierHistoryCursor(
      { completedAt: new Date('2026-12-12T10:00:00.000Z'), id: assignmentId },
      filterHash,
    );
    const decodedHistory = decodeCourierHistoryCursor(historyCursor, filterHash);
    expect(decodedHistory.id.toHexString()).toBe(assignmentId.toHexString());
    expect(() => decodeCourierHistoryCursor(historyCursor, 'wrong-digest')).toThrow(
      ReportingDomainError,
    );

    const adminCursor = encodeAdminCourierEarningsCursor(
      {
        courierId,
        earnedMinor: 12000,
        completedCount: 3,
        nameLower: 'ravi',
      },
      'earned_desc',
      filterHash,
    );
    const decodedAdmin = decodeAdminCourierEarningsCursor(adminCursor, 'earned_desc', filterHash);
    expect(decodedAdmin.earnedMinor).toBe(12000);
    // Changing sort key must reject stale cursor
    expect(() =>
      decodeAdminCourierEarningsCursor(adminCursor, 'completed_desc', filterHash),
    ).toThrow(ReportingDomainError);
  });
});
