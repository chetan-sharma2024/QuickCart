'use client';

import type { AdminDailyFinancialPoint, DailyCourierEarningsPoint } from '@quickcart/contracts';
import { useMemo, useState, useSyncExternalStore } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { groupAdminDailySeries, groupCourierDailySeries } from '@/lib/client/reporting-dates';
import { formatMinorMoney } from '@/lib/client/store-format';

function formatCompactAxisMoney(minor: number, currency: string): string {
  const major = minor / 100;
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(major);
  } catch {
    return `${currency} ${Math.round(major)}`;
  }
}

interface AdminRevenueChartProps {
  daily: readonly AdminDailyFinancialPoint[];
  currency: string;
  timeZone: string;
}

const subscribeHydration = (): (() => void) => () => undefined;

function useIsHydrated(): boolean {
  return useSyncExternalStore(
    subscribeHydration,
    () => true,
    () => false,
  );
}

export function AdminRevenueAnalyticsSection({
  daily,
  currency,
  timeZone,
}: AdminRevenueChartProps) {
  const [granularity, setGranularity] = useState<'daily' | 'weekly'>('daily');
  const [viewMode, setViewMode] = useState<'chart' | 'table'>('chart');
  const mounted = useIsHydrated();

  const chartData = useMemo(
    () =>
      groupAdminDailySeries(daily, granularity).map((row) => ({
        ...row,
        completedGrossMajor: row.completedGrossMinor / 100,
        netReceiptsMajor: row.netReceiptsMinor / 100,
      })),
    [daily, granularity],
  );

  return (
    <section
      aria-labelledby="admin-revenue-chart-heading"
      className="rounded-xl border border-[#D8E4DE] bg-white p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#D8E4DE] pb-4">
        <div>
          <h2 id="admin-revenue-chart-heading" className="text-base font-semibold text-[#142B26]">
            Revenue & net receipts trend
          </h2>
          <p className="text-xs text-[#3C5750]">
            Grouped by {timeZone} calendar days · {currency} store minor units
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Chart granularity"
            className="inline-flex rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-0.5"
          >
            <button
              type="button"
              onClick={() => setGranularity('daily')}
              aria-pressed={granularity === 'daily'}
              className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${
                granularity === 'daily'
                  ? 'bg-[#075E46] text-white'
                  : 'text-[#3C5750] hover:text-[#142B26]'
              }`}
            >
              Daily
            </button>
            <button
              type="button"
              onClick={() => setGranularity('weekly')}
              aria-pressed={granularity === 'weekly'}
              className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${
                granularity === 'weekly'
                  ? 'bg-[#075E46] text-white'
                  : 'text-[#3C5750] hover:text-[#142B26]'
              }`}
            >
              Weekly
            </button>
          </div>

          <div
            role="group"
            aria-label="Visualization mode"
            className="inline-flex rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-0.5"
          >
            <button
              type="button"
              onClick={() => setViewMode('chart')}
              aria-pressed={viewMode === 'chart'}
              className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${
                viewMode === 'chart'
                  ? 'bg-[#075E46] text-white'
                  : 'text-[#3C5750] hover:text-[#142B26]'
              }`}
            >
              Chart
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              aria-pressed={viewMode === 'table'}
              className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${
                viewMode === 'table'
                  ? 'bg-[#075E46] text-white'
                  : 'text-[#3C5750] hover:text-[#142B26]'
              }`}
            >
              Table
            </button>
          </div>
        </div>
      </div>

      {chartData.length === 0 ? (
        <p className="py-10 text-center text-sm text-[#3C5750]">
          No financial activity recorded in the selected window.
        </p>
      ) : viewMode === 'chart' ? (
        <div className="mt-4 h-[290px] w-full min-w-0">
          {mounted ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 10, right: 12, left: 4, bottom: 4 }}>
                <CartesianGrid stroke="#E2ECE7" strokeDasharray="3 3" />
                <XAxis
                  dataKey="label"
                  tick={{ fill: '#3C5750', fontSize: 12 }}
                  axisLine={{ stroke: '#D8E4DE' }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: '#3C5750', fontSize: 12 }}
                  axisLine={{ stroke: '#D8E4DE' }}
                  tickLine={false}
                  tickFormatter={(val: number) =>
                    formatCompactAxisMoney(Math.round(val * 100), currency)
                  }
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) {
                      return null;
                    }
                    const item = payload[0]?.payload as (typeof chartData)[number] | undefined;
                    if (!item) {
                      return null;
                    }
                    return (
                      <div className="rounded-lg border border-[#D8E4DE] bg-white p-3 text-xs text-[#142B26] shadow-sm">
                        <p className="font-semibold">{item.rangeKey}</p>
                        <p className="qc-tabular mt-1 text-[#075E46]">
                          Completed Gross: {formatMinorMoney(item.completedGrossMinor, currency)}
                        </p>
                        <p className="qc-tabular text-[#0F766E]">
                          Net Receipts: {formatMinorMoney(item.netReceiptsMinor, currency)}
                        </p>
                        <p className="qc-tabular text-[#3C5750]">
                          Delivered Orders: {item.orderCount}
                        </p>
                      </div>
                    );
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 12, color: '#3C5750' }} />
                <Area
                  type="monotone"
                  dataKey="completedGrossMajor"
                  name="Completed gross"
                  stroke="#075E46"
                  fill="#075E46"
                  fillOpacity={0.14}
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="netReceiptsMajor"
                  name="Net receipts"
                  stroke="#0F766E"
                  fill="#0F766E"
                  fillOpacity={0.1}
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full w-full animate-pulse rounded-lg bg-[#F7FAF8]" />
          )}
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                <th scope="col" className="px-4 py-2.5">
                  Period ({timeZone})
                </th>
                <th scope="col" className="px-4 py-2.5 text-right">
                  Delivered orders
                </th>
                <th scope="col" className="px-4 py-2.5 text-right">
                  Completed gross
                </th>
                <th scope="col" className="px-4 py-2.5 text-right">
                  Net receipts
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D8E4DE]">
              {chartData.map((row) => (
                <tr key={row.rangeKey} className="hover:bg-[#F7FAF8]">
                  <td className="qc-tabular px-4 py-2.5 font-medium text-[#142B26]">
                    {row.rangeKey}
                  </td>
                  <td className="qc-tabular px-4 py-2.5 text-right text-[#3C5750]">
                    {row.orderCount}
                  </td>
                  <td className="qc-tabular px-4 py-2.5 text-right font-semibold text-[#142B26]">
                    {formatMinorMoney(row.completedGrossMinor, currency)}
                  </td>
                  <td
                    className={`qc-tabular px-4 py-2.5 text-right font-semibold ${
                      row.netReceiptsMinor < 0 ? 'text-[#B42318]' : 'text-[#075E46]'
                    }`}
                  >
                    {formatMinorMoney(row.netReceiptsMinor, currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

interface CourierEarningsChartProps {
  daily: readonly DailyCourierEarningsPoint[];
  currency: string;
  timeZone: string;
}

export function CourierEarningsAnalyticsSection({
  daily,
  currency,
  timeZone,
}: CourierEarningsChartProps) {
  const [granularity, setGranularity] = useState<'daily' | 'weekly'>('daily');
  const [viewMode, setViewMode] = useState<'chart' | 'table'>('chart');
  const mounted = useIsHydrated();

  const chartData = useMemo(
    () =>
      groupCourierDailySeries(daily, granularity).map((row) => ({
        ...row,
        earningsMajor: row.earningsMinor / 100,
      })),
    [daily, granularity],
  );

  return (
    <section
      aria-labelledby="courier-earnings-chart-heading"
      className="rounded-xl border border-[#D8E4DE] bg-white p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#D8E4DE] pb-4">
        <div>
          <h2
            id="courier-earnings-chart-heading"
            className="text-base font-semibold text-[#142B26]"
          >
            Earned breakdown ({granularity === 'daily' ? 'Daily' : 'Weekly'})
          </h2>
          <p className="text-xs text-[#3C5750]">
            Completed assignment snapshots grouped in {timeZone} ({currency})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Earnings chart granularity"
            className="inline-flex rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-0.5"
          >
            <button
              type="button"
              onClick={() => setGranularity('daily')}
              aria-pressed={granularity === 'daily'}
              className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${
                granularity === 'daily'
                  ? 'bg-[#075E46] text-white'
                  : 'text-[#3C5750] hover:text-[#142B26]'
              }`}
            >
              Daily
            </button>
            <button
              type="button"
              onClick={() => setGranularity('weekly')}
              aria-pressed={granularity === 'weekly'}
              className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${
                granularity === 'weekly'
                  ? 'bg-[#075E46] text-white'
                  : 'text-[#3C5750] hover:text-[#142B26]'
              }`}
            >
              Weekly
            </button>
          </div>

          <div
            role="group"
            aria-label="Earnings view mode"
            className="inline-flex rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-0.5"
          >
            <button
              type="button"
              onClick={() => setViewMode('chart')}
              aria-pressed={viewMode === 'chart'}
              className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${
                viewMode === 'chart'
                  ? 'bg-[#075E46] text-white'
                  : 'text-[#3C5750] hover:text-[#142B26]'
              }`}
            >
              Chart
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              aria-pressed={viewMode === 'table'}
              className={`min-h-[36px] rounded-md px-3 text-xs font-semibold ${
                viewMode === 'table'
                  ? 'bg-[#075E46] text-white'
                  : 'text-[#3C5750] hover:text-[#142B26]'
              }`}
            >
              Table
            </button>
          </div>
        </div>
      </div>

      {chartData.length === 0 ? (
        <p className="py-10 text-center text-sm text-[#3C5750]">
          No completed assignments recorded in this period.
        </p>
      ) : viewMode === 'chart' ? (
        <div className="mt-4 h-[260px] w-full min-w-0">
          {mounted ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 10, right: 12, left: 4, bottom: 4 }}>
                <CartesianGrid stroke="#E2ECE7" strokeDasharray="3 3" />
                <XAxis
                  dataKey="label"
                  tick={{ fill: '#3C5750', fontSize: 12 }}
                  axisLine={{ stroke: '#D8E4DE' }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: '#3C5750', fontSize: 12 }}
                  axisLine={{ stroke: '#D8E4DE' }}
                  tickLine={false}
                  tickFormatter={(val: number) =>
                    formatCompactAxisMoney(Math.round(val * 100), currency)
                  }
                />
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) {
                      return null;
                    }
                    const item = payload[0]?.payload as (typeof chartData)[number] | undefined;
                    if (!item) {
                      return null;
                    }
                    return (
                      <div className="rounded-lg border border-[#D8E4DE] bg-white p-3 text-xs text-[#142B26] shadow-sm">
                        <p className="font-semibold">{item.rangeKey}</p>
                        <p className="qc-tabular mt-1 text-[#075E46]">
                          Earned: {formatMinorMoney(item.earningsMinor, currency)}
                        </p>
                        <p className="qc-tabular text-[#3C5750]">
                          Completed Deliveries: {item.count}
                        </p>
                      </div>
                    );
                  }}
                />
                <Bar dataKey="earningsMajor" name="Earned" fill="#075E46" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-full w-full animate-pulse rounded-lg bg-[#F7FAF8]" />
          )}
        </div>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                <th scope="col" className="px-4 py-2.5">
                  Period ({timeZone})
                </th>
                <th scope="col" className="px-4 py-2.5 text-right">
                  Deliveries
                </th>
                <th scope="col" className="px-4 py-2.5 text-right">
                  Earned
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D8E4DE]">
              {chartData.map((row) => (
                <tr key={row.rangeKey} className="hover:bg-[#F7FAF8]">
                  <td className="qc-tabular px-4 py-2.5 font-medium text-[#142B26]">
                    {row.rangeKey}
                  </td>
                  <td className="qc-tabular px-4 py-2.5 text-right text-[#3C5750]">{row.count}</td>
                  <td className="qc-tabular px-4 py-2.5 text-right font-semibold text-[#075E46]">
                    {formatMinorMoney(row.earningsMinor, currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
