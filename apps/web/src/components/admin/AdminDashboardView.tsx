'use client';

import {
  ORDER_STATUSES,
  type AdminCourierEarningsRow,
  type AdminCourierEarningsSort,
  type AdminDashboardReportDto,
  type PaginationMeta,
} from '@quickcart/contracts';
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  Boxes,
  ClipboardList,
  RefreshCw,
  RotateCcw,
  Truck,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AdminRevenueAnalyticsSection } from '@/components/charts/AnalyticsCharts';
import { ApiRequestError, apiFetch, isAbortError } from '@/lib/client/api';
import {
  getTodayDateInTimeZone,
  shiftCalendarDate,
  validateClientDateRange,
} from '@/lib/client/reporting-dates';
import { formatMinorMoney, formatOrderStatusLabel } from '@/lib/client/store-format';

interface AdminDashboardViewProps {
  initialDashboard: AdminDashboardReportDto | null;
  initialCourierEarnings: AdminCourierEarningsRow[];
  initialCourierMeta: PaginationMeta;
  initialFromDate: string;
  initialToDate: string;
  initialSort: AdminCourierEarningsSort;
  initialError?: string | null;
}

const SORT_LABELS: Record<AdminCourierEarningsSort, string> = {
  earned_desc: 'Highest earned',
  completed_desc: 'Most completed deliveries',
  name_asc: 'Courier name (A–Z)',
};

export function AdminDashboardView({
  initialDashboard,
  initialCourierEarnings,
  initialCourierMeta,
  initialFromDate,
  initialToDate,
  initialSort,
  initialError = null,
}: AdminDashboardViewProps) {
  const [dashboard, setDashboard] = useState<AdminDashboardReportDto | null>(initialDashboard);
  const [courierRows, setCourierRows] = useState<AdminCourierEarningsRow[]>(initialCourierEarnings);
  const [courierMeta, setCourierMeta] = useState<PaginationMeta>(initialCourierMeta);
  const [appliedFrom, setAppliedFrom] = useState<string>(initialFromDate);
  const [appliedTo, setAppliedTo] = useState<string>(initialToDate);
  const [draftFrom, setDraftFrom] = useState<string>(initialFromDate);
  const [draftTo, setDraftTo] = useState<string>(initialToDate);
  const [sort, setSort] = useState<AdminCourierEarningsSort>(initialSort);
  const [selectedCourierId, setSelectedCourierId] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [courierLoading, setCourierLoading] = useState<boolean>(false);
  const [loadingMoreCouriers, setLoadingMoreCouriers] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [courierError, setCourierError] = useState<string | null>(null);

  const dashboardAbortRef = useRef<AbortController | null>(null);
  const courierAbortRef = useRef<AbortController | null>(null);

  const timeZone = dashboard?.timeZone ?? 'Asia/Kolkata';
  const currency = dashboard?.currency ?? 'INR';
  const todayInStoreTz = getTodayDateInTimeZone(timeZone);

  useEffect(() => {
    return () => {
      dashboardAbortRef.current?.abort();
      courierAbortRef.current?.abort();
    };
  }, []);

  const fetchCourierBreakdown = useCallback(
    async (options: {
      from: string;
      to: string;
      sort: AdminCourierEarningsSort;
      courierId: string;
      cursor?: string | null;
      append?: boolean;
    }): Promise<void> => {
      const append = Boolean(options.append && options.cursor);
      if (!append) {
        courierAbortRef.current?.abort();
      }
      const controller = new AbortController();
      if (!append) {
        courierAbortRef.current = controller;
      }

      if (append) {
        setLoadingMoreCouriers(true);
      } else {
        setCourierLoading(true);
      }
      setCourierError(null);

      try {
        const searchParams = new URLSearchParams({
          from: options.from,
          to: options.to,
          sort: options.sort,
          limit: '20',
        });
        if (options.courierId) {
          searchParams.set('courierId', options.courierId);
        }
        if (options.cursor) {
          searchParams.set('cursor', options.cursor);
        }

        const res = await apiFetch<AdminCourierEarningsRow[]>(
          `/api/admin/courier-earnings?${searchParams.toString()}`,
          { signal: controller.signal },
        );

        setCourierRows((prev) => {
          if (!append) {
            return res.data;
          }
          const seen = new Set(prev.map((row) => row.courierId));
          const merged = [...prev];
          for (const row of res.data) {
            if (!seen.has(row.courierId)) {
              merged.push(row);
            }
          }
          return merged;
        });
        setCourierMeta(res.meta ?? { nextCursor: null, limit: 20 });
      } catch (error: unknown) {
        if (isAbortError(error) || controller.signal.aborted) {
          return;
        }
        setCourierError(
          error instanceof ApiRequestError ? error.message : 'Unable to load per-courier earnings.',
        );
      } finally {
        if (append) {
          setLoadingMoreCouriers(false);
        } else {
          setCourierLoading(false);
        }
      }
    },
    [],
  );

  const loadRange = useCallback(
    async (
      nextFrom: string,
      nextTo: string,
      nextSort: AdminCourierEarningsSort,
      nextCourierId: string,
    ): Promise<void> => {
      const clientCheck = validateClientDateRange(nextFrom, nextTo);
      if (clientCheck) {
        setValidationError(clientCheck);
        return;
      }

      dashboardAbortRef.current?.abort();
      courierAbortRef.current?.abort();
      const dashController = new AbortController();
      const courierController = new AbortController();
      dashboardAbortRef.current = dashController;
      courierAbortRef.current = courierController;

      setValidationError(null);
      setErrorMessage(null);
      setCourierError(null);
      setLoading(true);
      setCourierLoading(true);

      try {
        const dashParams = new URLSearchParams({ from: nextFrom, to: nextTo });
        const courierParams = new URLSearchParams({
          from: nextFrom,
          to: nextTo,
          sort: nextSort,
          limit: '20',
        });
        if (nextCourierId) {
          courierParams.set('courierId', nextCourierId);
        }

        const [dashRes, courierRes] = await Promise.all([
          apiFetch<AdminDashboardReportDto>(`/api/admin/dashboard?${dashParams.toString()}`, {
            signal: dashController.signal,
          }),
          apiFetch<AdminCourierEarningsRow[]>(
            `/api/admin/courier-earnings?${courierParams.toString()}`,
            { signal: courierController.signal },
          ),
        ]);

        setDashboard(dashRes.data);
        setCourierRows(courierRes.data);
        setCourierMeta(courierRes.meta ?? { nextCursor: null, limit: 20 });
        setAppliedFrom(nextFrom);
        setAppliedTo(nextTo);
        setDraftFrom(nextFrom);
        setDraftTo(nextTo);
      } catch (error: unknown) {
        if (
          isAbortError(error) ||
          dashController.signal.aborted ||
          courierController.signal.aborted
        ) {
          return;
        }
        setErrorMessage(
          error instanceof ApiRequestError
            ? error.message
            : 'Unable to load store analytics. Please retry.',
        );
      } finally {
        setLoading(false);
        setCourierLoading(false);
      }
    },
    [],
  );

  const handlePreset = (daysBack: number): void => {
    const nextTo = todayInStoreTz;
    const nextFrom = daysBack === 0 ? nextTo : shiftCalendarDate(nextTo, -daysBack);
    setDraftFrom(nextFrom);
    setDraftTo(nextTo);
    void loadRange(nextFrom, nextTo, sort, selectedCourierId);
  };

  const handleApplyCustomRange = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void loadRange(draftFrom, draftTo, sort, selectedCourierId);
  };

  const handleSortChange = (nextSort: AdminCourierEarningsSort): void => {
    setSort(nextSort);
    void fetchCourierBreakdown({
      from: appliedFrom,
      to: appliedTo,
      sort: nextSort,
      courierId: selectedCourierId,
    });
  };

  const handleFilterCourier = (courierId: string): void => {
    const nextId = selectedCourierId === courierId ? '' : courierId;
    setSelectedCourierId(nextId);
    void fetchCourierBreakdown({
      from: appliedFrom,
      to: appliedTo,
      sort,
      courierId: nextId,
    });
  };

  const isTodayActive = appliedFrom === todayInStoreTz && appliedTo === todayInStoreTz;
  const is7DaysActive =
    appliedFrom === shiftCalendarDate(todayInStoreTz, -6) && appliedTo === todayInStoreTz;
  const is30DaysActive =
    appliedFrom === shiftCalendarDate(todayInStoreTz, -29) && appliedTo === todayInStoreTz;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#142B26] sm:text-[28px] sm:leading-[36px]">
            Operations overview
          </h1>
          <p className="mt-1 text-sm text-[#3C5750]">
            Reconciled completed gross sales, payment receipts, confirmed refunds, and live
            fulfillment queues in <span className="font-semibold text-[#142B26]">{timeZone}</span> (
            {currency}).
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link
            href="/admin/orders"
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            <span>Open order queue</span>
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
          <Link
            href="/admin/dispatch"
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            Dispatch console
          </Link>
        </div>
      </div>

      <section
        aria-label="Reporting date window"
        className="rounded-xl border border-[#D8E4DE] bg-white p-4"
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
              Window
            </span>
            <button
              type="button"
              onClick={() => handlePreset(0)}
              aria-pressed={isTodayActive}
              className={`min-h-[40px] rounded-lg border px-3 text-xs font-semibold ${
                isTodayActive
                  ? 'border-[#075E46] bg-[#075E46] text-white'
                  : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#142B26] hover:border-[#075E46]'
              }`}
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => handlePreset(6)}
              aria-pressed={is7DaysActive}
              className={`min-h-[40px] rounded-lg border px-3 text-xs font-semibold ${
                is7DaysActive
                  ? 'border-[#075E46] bg-[#075E46] text-white'
                  : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#142B26] hover:border-[#075E46]'
              }`}
            >
              Last 7 Days
            </button>
            <button
              type="button"
              onClick={() => handlePreset(29)}
              aria-pressed={is30DaysActive}
              className={`min-h-[40px] rounded-lg border px-3 text-xs font-semibold ${
                is30DaysActive
                  ? 'border-[#075E46] bg-[#075E46] text-white'
                  : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#142B26] hover:border-[#075E46]'
              }`}
            >
              Last 30 Days
            </button>
          </div>

          <form onSubmit={handleApplyCustomRange} className="flex flex-wrap items-end gap-2">
            <div>
              <label
                htmlFor="admin-report-from"
                className="block text-[11px] font-semibold uppercase tracking-wide text-[#3C5750]"
              >
                From
              </label>
              <input
                id="admin-report-from"
                type="date"
                value={draftFrom}
                onChange={(event) => setDraftFrom(event.target.value)}
                className="qc-tabular mt-1 h-10 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 text-sm text-[#142B26] focus:border-[#075E46] focus:bg-white"
              />
            </div>
            <div>
              <label
                htmlFor="admin-report-to"
                className="block text-[11px] font-semibold uppercase tracking-wide text-[#3C5750]"
              >
                To
              </label>
              <input
                id="admin-report-to"
                type="date"
                value={draftTo}
                onChange={(event) => setDraftTo(event.target.value)}
                className="qc-tabular mt-1 h-10 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 text-sm text-[#142B26] focus:border-[#075E46] focus:bg-white"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#075E46] bg-[#075E46] px-3.5 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
            >
              <RefreshCw
                aria-hidden="true"
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
              />
              <span>Apply range</span>
            </button>
          </form>
        </div>

        <p className="qc-tabular mt-2 text-xs text-[#3C5750]">
          Showing {appliedFrom} to {appliedTo} ({timeZone}, max 90 days)
        </p>

        {validationError ? (
          <div
            role="alert"
            className="mt-3 rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] px-3.5 py-2.5 text-xs font-medium text-[#7A1B14]"
          >
            {validationError}
          </div>
        ) : null}
      </section>

      {errorMessage ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-5 text-sm text-[#7A1B14]"
        >
          <p>{errorMessage}</p>
          <button
            type="button"
            onClick={() => void loadRange(appliedFrom, appliedTo, sort, selectedCourierId)}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            Retry
          </button>
        </div>
      ) : null}

      {dashboard ? (
        <>
          <section aria-labelledby="admin-financial-kpis-heading" className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2
                id="admin-financial-kpis-heading"
                className="text-base font-semibold text-[#142B26]"
              >
                Reconciled financial summary
              </h2>
              <p className="text-xs text-[#3C5750]">
                Strict separation: gross sales, payment channels, confirmed refunds, and earned
                courier obligations
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <div className="rounded-xl border border-[#D8E4DE] bg-white p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    Completed gross sales
                  </span>
                  <ClipboardList aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                </div>
                <p className="qc-tabular mt-2 text-2xl font-semibold text-[#142B26]">
                  {formatMinorMoney(dashboard.completedGrossMinor, currency)}
                </p>
                <div className="mt-2 flex items-center justify-between text-xs text-[#3C5750]">
                  <span>Delivered orders in period</span>
                  <Link
                    href="/admin/orders?orderStatus=Delivered"
                    className="font-semibold text-[#075E46] hover:underline"
                  >
                    Orders
                  </Link>
                </div>
              </div>

              <div className="rounded-xl border border-[#D8E4DE] bg-white p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    Online receipts
                  </span>
                  <Banknote aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                </div>
                <p className="qc-tabular mt-2 text-2xl font-semibold text-[#142B26]">
                  {formatMinorMoney(dashboard.onlineReceiptsMinor, currency)}
                </p>
                <div className="mt-2 flex items-center justify-between text-xs text-[#3C5750]">
                  <span>Verified Stripe payments</span>
                  <Link
                    href="/admin/payments"
                    className="font-semibold text-[#075E46] hover:underline"
                  >
                    Payments
                  </Link>
                </div>
              </div>

              <div className="rounded-xl border border-[#D8E4DE] bg-white p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    COD collected
                  </span>
                  <Banknote aria-hidden="true" className="h-4 w-4 text-[#0F766E]" />
                </div>
                <p className="qc-tabular mt-2 text-2xl font-semibold text-[#142B26]">
                  {formatMinorMoney(dashboard.codCollectedMinor, currency)}
                </p>
                <div className="mt-2 flex items-center justify-between text-xs text-[#3C5750]">
                  <span>Confirmed cash handoffs</span>
                  <Link
                    href="/admin/finance"
                    className="font-semibold text-[#075E46] hover:underline"
                  >
                    Finance
                  </Link>
                </div>
              </div>

              <div className="rounded-xl border border-[#D8E4DE] bg-white p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    Confirmed refunds
                  </span>
                  <RotateCcw aria-hidden="true" className="h-4 w-4 text-[#8A4A00]" />
                </div>
                <p className="qc-tabular mt-2 text-2xl font-semibold text-[#142B26]">
                  {formatMinorMoney(dashboard.refundsMinor, currency)}
                </p>
                <div className="mt-2 flex items-center justify-between text-xs text-[#3C5750]">
                  <span>Succeeded refund records</span>
                  <Link
                    href="/admin/refunds"
                    className="font-semibold text-[#075E46] hover:underline"
                  >
                    Refunds
                  </Link>
                </div>
              </div>

              <div className="rounded-xl border border-[#D8E4DE] bg-white p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    Net receipts
                  </span>
                  <Banknote aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                </div>
                <p
                  className={`qc-tabular mt-2 text-2xl font-semibold ${
                    dashboard.netReceiptsMinor < 0 ? 'text-[#B42318]' : 'text-[#075E46]'
                  }`}
                >
                  {formatMinorMoney(dashboard.netReceiptsMinor, currency)}
                </p>
                <p className="mt-2 text-xs text-[#3C5750]">
                  Online receipts + COD collected − Confirmed refunds
                </p>
              </div>

              <div className="rounded-xl border border-[#D8E4DE] bg-white p-5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    Courier earned
                  </span>
                  <Truck aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                </div>
                <p className="qc-tabular mt-2 text-2xl font-semibold text-[#142B26]">
                  {formatMinorMoney(dashboard.courierEarnedMinor, currency)}
                </p>
                <div className="mt-2 flex items-center justify-between text-xs text-[#3C5750]">
                  <span>Earned on completed trips (unsettled ledger)</span>
                  <Link
                    href="/admin/dispatch"
                    className="font-semibold text-[#075E46] hover:underline"
                  >
                    Dispatch
                  </Link>
                </div>
              </div>
            </div>
          </section>

          <AdminRevenueAnalyticsSection
            daily={dashboard.daily}
            currency={currency}
            timeZone={timeZone}
          />

          <section aria-labelledby="admin-live-ops-heading" className="space-y-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="admin-live-ops-heading" className="text-base font-semibold text-[#142B26]">
                Live operational snapshot
              </h2>
              <p className="text-xs text-[#3C5750]">
                Current store state across active queues (independent of selected date range)
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <Link
                href="/admin/dispatch?queue=ready"
                className="rounded-xl border border-[#D8E4DE] bg-white p-5 hover:border-[#075E46]"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    Pending dispatch
                  </span>
                  <Truck aria-hidden="true" className="h-4 w-4 text-[#8A4A00]" />
                </div>
                <p className="qc-tabular mt-2 text-2xl font-semibold text-[#142B26]">
                  {dashboard.pendingDispatchCount}
                </p>
                <p className="mt-1 text-xs text-[#075E46]">ReadyForPickup orders waiting claim</p>
              </Link>

              <Link
                href="/admin/inventory"
                className="rounded-xl border border-[#D8E4DE] bg-white p-5 hover:border-[#075E46]"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    Low stock SKUs
                  </span>
                  <Boxes aria-hidden="true" className="h-4 w-4 text-[#B42318]" />
                </div>
                <p className="qc-tabular mt-2 text-2xl font-semibold text-[#142B26]">
                  {dashboard.lowStockCount}
                </p>
                <p className="mt-1 text-xs text-[#075E46]">Active products at or below threshold</p>
              </Link>

              <Link
                href="/admin/users"
                className="rounded-xl border border-[#D8E4DE] bg-white p-5 hover:border-[#075E46]"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    Active couriers
                  </span>
                  <Users aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                </div>
                <p className="qc-tabular mt-2 text-2xl font-semibold text-[#142B26]">
                  {dashboard.activeCourierCount}
                </p>
                <p className="mt-1 text-xs text-[#075E46]">
                  Available partners with fresh heartbeat
                </p>
              </Link>
            </div>

            <div className="rounded-xl border border-[#D8E4DE] bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
                <h3 className="text-sm font-semibold text-[#142B26]">
                  Live order pipeline by status
                </h3>
                {dashboard.orderCountsByStatus.DeliveryFailed > 0 ? (
                  <Link
                    href="/admin/dispatch/failures"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#B42318] hover:underline"
                  >
                    <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Resolve failed custody</span>
                  </Link>
                ) : null}
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                {ORDER_STATUSES.map((status) => {
                  const count = dashboard.orderCountsByStatus[status];
                  return (
                    <Link
                      key={status}
                      href={`/admin/orders?orderStatus=${encodeURIComponent(status)}`}
                      className="rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 py-2.5 hover:border-[#075E46]"
                    >
                      <p className="truncate text-xs font-medium text-[#3C5750]">
                        {formatOrderStatusLabel(status)}
                      </p>
                      <p className="qc-tabular mt-1 text-lg font-semibold text-[#142B26]">
                        {count}
                      </p>
                    </Link>
                  );
                })}
              </div>
            </div>
          </section>
        </>
      ) : null}

      <section
        aria-labelledby="admin-courier-earnings-heading"
        className="rounded-xl border border-[#D8E4DE] bg-white"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#D8E4DE] px-5 py-4">
          <div>
            <h2
              id="admin-courier-earnings-heading"
              className="text-base font-semibold text-[#142B26]"
            >
              Per-courier completed earnings
            </h2>
            <p className="text-xs text-[#3C5750]">
              Immutable earned totals per courier for {appliedFrom} to {appliedTo} ({timeZone})
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedCourierId ? (
              <button
                type="button"
                onClick={() => handleFilterCourier('')}
                className="min-h-[38px] rounded-lg border border-[#075E46] bg-[#EBF5F0] px-3 text-xs font-semibold text-[#075E46] hover:bg-[#D8E4DE]"
              >
                Clear courier filter
              </button>
            ) : null}

            <label htmlFor="admin-courier-sort" className="sr-only">
              Sort courier earnings
            </label>
            <select
              id="admin-courier-sort"
              value={sort}
              onChange={(event) => handleSortChange(event.target.value as AdminCourierEarningsSort)}
              className="h-10 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 text-xs font-semibold text-[#142B26] focus:border-[#075E46] focus:bg-white"
            >
              {(Object.keys(SORT_LABELS) as AdminCourierEarningsSort[]).map((sortKey) => (
                <option key={sortKey} value={sortKey}>
                  Sort: {SORT_LABELS[sortKey]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {courierError ? (
          <div
            role="alert"
            className="m-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] px-4 py-3 text-xs text-[#7A1B14]"
          >
            <p>{courierError}</p>
            <button
              type="button"
              onClick={() =>
                void fetchCourierBreakdown({
                  from: appliedFrom,
                  to: appliedTo,
                  sort,
                  courierId: selectedCourierId,
                })
              }
              className="rounded-md border border-[#D8E4DE] bg-white px-3 py-1.5 font-semibold text-[#142B26]"
            >
              Retry
            </button>
          </div>
        ) : courierLoading && courierRows.length === 0 ? (
          <div className="divide-y divide-[#D8E4DE] p-5" aria-busy="true">
            {[0, 1, 2].map((idx) => (
              <div key={idx} className="h-10 animate-pulse bg-[#F7FAF8] py-2" />
            ))}
          </div>
        ) : courierRows.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-[#3C5750]">
            No completed deliveries recorded for couriers in this date window.
          </p>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                    <th scope="col" className="px-5 py-3">
                      Courier
                    </th>
                    <th scope="col" className="px-5 py-3 text-right">
                      Completed trips
                    </th>
                    <th scope="col" className="px-5 py-3 text-right">
                      Earned
                    </th>
                    <th scope="col" className="px-5 py-3 text-right">
                      Scope
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#D8E4DE]">
                  {courierRows.map((row) => {
                    const isFocused = selectedCourierId === row.courierId;
                    return (
                      <tr key={row.courierId} className="hover:bg-[#F7FAF8]">
                        <td className="px-5 py-3 font-medium text-[#142B26]">{row.name}</td>
                        <td className="qc-tabular px-5 py-3 text-right text-[#3C5750]">
                          {row.completedCount}
                        </td>
                        <td className="qc-tabular px-5 py-3 text-right font-semibold text-[#075E46]">
                          {formatMinorMoney(row.earnedMinor, row.currency)}
                        </td>
                        <td className="px-5 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleFilterCourier(row.courierId)}
                            className="text-xs font-semibold text-[#075E46] hover:underline"
                          >
                            {isFocused ? 'Show all' : 'Isolate'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <ul className="divide-y divide-[#D8E4DE] md:hidden">
              {courierRows.map((row) => (
                <li key={row.courierId} className="flex items-center justify-between gap-3 p-4">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-[#142B26]">{row.name}</p>
                    <p className="qc-tabular text-xs text-[#3C5750]">
                      {row.completedCount} completed deliveries
                    </p>
                  </div>
                  <p className="qc-tabular shrink-0 text-sm font-semibold text-[#075E46]">
                    {formatMinorMoney(row.earnedMinor, row.currency)}
                  </p>
                </li>
              ))}
            </ul>
          </>
        )}

        {courierMeta.nextCursor ? (
          <div className="border-t border-[#D8E4DE] px-5 py-4">
            <button
              type="button"
              onClick={() =>
                void fetchCourierBreakdown({
                  from: appliedFrom,
                  to: appliedTo,
                  sort,
                  courierId: selectedCourierId,
                  cursor: courierMeta.nextCursor,
                  append: true,
                })
              }
              disabled={loadingMoreCouriers}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
            >
              {loadingMoreCouriers ? 'Loading couriers...' : 'Load more couriers'}
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
