'use client';

import type { CourierEarningsReportDto, PaginationMeta } from '@quickcart/contracts';
import { Banknote, CheckCircle2, Info, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CourierEarningsAnalyticsSection } from '@/components/charts/AnalyticsCharts';
import { ApiRequestError, apiFetch, isAbortError } from '@/lib/client/api';
import {
  getTodayDateInTimeZone,
  shiftCalendarDate,
  validateClientDateRange,
} from '@/lib/client/reporting-dates';
import { formatMinorMoney, formatOrderTimestamp } from '@/lib/client/store-format';

interface CourierEarningsViewProps {
  initialReport: CourierEarningsReportDto | null;
  initialMeta: PaginationMeta;
  initialFromDate: string;
  initialToDate: string;
  initialError?: string | null;
}

export function CourierEarningsView({
  initialReport,
  initialMeta,
  initialFromDate,
  initialToDate,
  initialError = null,
}: CourierEarningsViewProps) {
  const [report, setReport] = useState<CourierEarningsReportDto | null>(initialReport);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [appliedFrom, setAppliedFrom] = useState<string>(initialFromDate);
  const [appliedTo, setAppliedTo] = useState<string>(initialToDate);
  const [draftFrom, setDraftFrom] = useState<string>(initialFromDate);
  const [draftTo, setDraftTo] = useState<string>(initialToDate);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [validationError, setValidationError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const timeZone = report?.timeZone ?? 'Asia/Kolkata';
  const currency = report?.currency ?? 'INR';
  const todayInStoreTz = getTodayDateInTimeZone(timeZone);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const fetchEarnings = useCallback(
    async (options: {
      from: string;
      to: string;
      cursor?: string | null;
      append?: boolean;
    }): Promise<void> => {
      const append = Boolean(options.append && options.cursor);
      const clientCheck = validateClientDateRange(options.from, options.to);
      if (clientCheck) {
        setValidationError(clientCheck);
        return;
      }

      if (!append) {
        abortRef.current?.abort();
      }
      const controller = new AbortController();
      if (!append) {
        abortRef.current = controller;
      }

      setValidationError(null);
      setErrorMessage(null);
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }

      try {
        const searchParams = new URLSearchParams({
          from: options.from,
          to: options.to,
          limit: '20',
          sort: 'completed_desc',
        });
        if (options.cursor) {
          searchParams.set('cursor', options.cursor);
        }

        const res = await apiFetch<CourierEarningsReportDto>(
          `/api/delivery/earnings?${searchParams.toString()}`,
          { signal: controller.signal },
        );

        setReport((prev) => {
          if (!append || !prev) {
            return res.data;
          }
          const seen = new Set(prev.history.map((item) => item.id));
          const merged = [...prev.history];
          for (const row of res.data.history) {
            if (!seen.has(row.id)) {
              merged.push(row);
            }
          }
          return {
            ...res.data,
            history: merged,
          };
        });
        setMeta(res.meta ?? { nextCursor: null, limit: 20 });
        setAppliedFrom(options.from);
        setAppliedTo(options.to);
        setDraftFrom(options.from);
        setDraftTo(options.to);
      } catch (error: unknown) {
        if (isAbortError(error) || controller.signal.aborted) {
          return;
        }
        setErrorMessage(
          error instanceof ApiRequestError
            ? error.message
            : 'Unable to load earned delivery summary right now.',
        );
      } finally {
        if (append) {
          setLoadingMore(false);
        } else {
          setLoading(false);
        }
      }
    },
    [],
  );

  const handlePreset = (daysBack: number): void => {
    const nextTo = todayInStoreTz;
    const nextFrom = daysBack === 0 ? nextTo : shiftCalendarDate(nextTo, -daysBack);
    setDraftFrom(nextFrom);
    setDraftTo(nextTo);
    void fetchEarnings({ from: nextFrom, to: nextTo });
  };

  const handleApplyRange = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void fetchEarnings({ from: draftFrom, to: draftTo });
  };

  const isTodayActive = appliedFrom === todayInStoreTz && appliedTo === todayInStoreTz;
  const is7DaysActive =
    appliedFrom === shiftCalendarDate(todayInStoreTz, -6) && appliedTo === todayInStoreTz;
  const is30DaysActive =
    appliedFrom === shiftCalendarDate(todayInStoreTz, -29) && appliedTo === todayInStoreTz;

  const averagePerTripMinor =
    report && report.completedCount > 0
      ? Math.round(report.totalEarningsMinor / report.completedCount)
      : 0;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-[#142B26] sm:text-2xl">
          Earned delivery summary
        </h1>
        <p className="mt-1 text-sm text-[#3C5750]">
          Completed delivery earnings grouped in{' '}
          <span className="font-semibold text-[#142B26]">{timeZone}</span> ({currency}).
        </p>
      </div>

      <div className="flex items-start gap-2.5 rounded-xl border border-[#D8E4DE] bg-[#EBF5F0] p-3.5 text-xs text-[#142B26]">
        <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#075E46]" />
        <p>
          Amounts reflect the immutable earned fee captured when each delivery was completed. Bank
          transfers and payout settlements occur outside QuickCart.
        </p>
      </div>

      <section
        aria-label="Earnings date filter"
        className="rounded-xl border border-[#D8E4DE] bg-white p-4"
      >
        <div className="flex flex-wrap items-center gap-2">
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

        <form onSubmit={handleApplyRange} className="mt-3 flex flex-wrap items-end gap-2">
          <div>
            <label
              htmlFor="courier-earnings-from"
              className="block text-[11px] font-semibold uppercase tracking-wide text-[#3C5750]"
            >
              From
            </label>
            <input
              id="courier-earnings-from"
              type="date"
              value={draftFrom}
              onChange={(event) => setDraftFrom(event.target.value)}
              className="qc-tabular mt-1 h-10 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 text-sm text-[#142B26] focus:border-[#075E46] focus:bg-white"
            />
          </div>
          <div>
            <label
              htmlFor="courier-earnings-to"
              className="block text-[11px] font-semibold uppercase tracking-wide text-[#3C5750]"
            >
              To
            </label>
            <input
              id="courier-earnings-to"
              type="date"
              value={draftTo}
              onChange={(event) => setDraftTo(event.target.value)}
              className="qc-tabular mt-1 h-10 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 text-sm text-[#142B26] focus:border-[#075E46] focus:bg-white"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-[#075E46] px-3.5 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            />
            <span>Apply</span>
          </button>
        </form>

        <p className="qc-tabular mt-2 text-xs text-[#3C5750]">
          Showing {appliedFrom} to {appliedTo} (max 90 days)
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
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] p-4 text-sm text-[#7A1B14]"
        >
          <p>{errorMessage}</p>
          <button
            type="button"
            onClick={() => void fetchEarnings({ from: appliedFrom, to: appliedTo })}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            Retry
          </button>
        </div>
      ) : null}

      {report ? (
        <>
          <section aria-label="Earned summary" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-[#D8E4DE] bg-white p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                  Earned earnings
                </span>
                <Banknote aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              </div>
              <p className="qc-tabular mt-2 text-2xl font-semibold text-[#075E46]">
                {formatMinorMoney(report.totalEarningsMinor, currency)}
              </p>
            </div>

            <div className="rounded-xl border border-[#D8E4DE] bg-white p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                  Completed trips
                </span>
                <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
              </div>
              <p className="qc-tabular mt-2 text-2xl font-semibold text-[#142B26]">
                {report.completedCount}
              </p>
            </div>

            <div className="rounded-xl border border-[#D8E4DE] bg-white p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                  Avg per trip
                </span>
                <Banknote aria-hidden="true" className="h-4 w-4 text-[#3C5750]" />
              </div>
              <p className="qc-tabular mt-2 text-2xl font-semibold text-[#142B26]">
                {formatMinorMoney(averagePerTripMinor, currency)}
              </p>
            </div>
          </section>

          <CourierEarningsAnalyticsSection
            daily={report.daily}
            currency={currency}
            timeZone={timeZone}
          />

          <section
            aria-labelledby="courier-history-heading"
            className="rounded-xl border border-[#D8E4DE] bg-white"
          >
            <div className="border-b border-[#D8E4DE] px-4 py-3.5">
              <h2 id="courier-history-heading" className="text-base font-semibold text-[#142B26]">
                Completed assignment ledger
              </h2>
              <p className="text-xs text-[#3C5750]">Ordered newest completed first</p>
            </div>

            {report.history.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-[#3C5750]">
                No completed deliveries found in this date range.
              </p>
            ) : (
              <ul className="divide-y divide-[#D8E4DE]">
                {report.history.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                    <div className="min-w-0">
                      <p className="qc-tabular text-sm font-semibold text-[#142B26]">
                        Attempt #{item.attemptNumber} ·{' '}
                        <span className="font-mono text-xs text-[#3C5750]">
                          {item.id.slice(-8)}
                        </span>
                      </p>
                      <p className="qc-tabular mt-0.5 text-xs text-[#3C5750]">
                        Completed {formatOrderTimestamp(item.completedAt, timeZone)}
                      </p>
                    </div>
                    <p className="qc-tabular shrink-0 text-sm font-semibold text-[#075E46]">
                      {formatMinorMoney(item.courierPayoutMinor, item.currency)}
                    </p>
                  </li>
                ))}
              </ul>
            )}

            {meta.nextCursor ? (
              <div className="border-t border-[#D8E4DE] px-4 py-3.5">
                <button
                  type="button"
                  onClick={() =>
                    void fetchEarnings({
                      from: appliedFrom,
                      to: appliedTo,
                      cursor: meta.nextCursor,
                      append: true,
                    })
                  }
                  disabled={loadingMore}
                  className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
                >
                  {loadingMore ? 'Loading older deliveries...' : 'Load older deliveries'}
                </button>
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}
