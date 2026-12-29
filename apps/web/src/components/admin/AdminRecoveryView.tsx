'use client';

import { ArrowUpRight, RefreshCw, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import {
  RECOVERY_FILTER_KINDS,
  RECOVERY_QUEUE_STATUS_FILTERS,
  type PaginationMeta,
  type RecoveryItemDto,
  type RecoveryRetryInput,
  type RecoveryRetryResultDto,
} from '@quickcart/contracts';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import { formatOrderTimestamp } from '@/lib/client/store-format';

export interface AdminRecoveryFilterState {
  kind: string;
  status: string;
  from: string;
  to: string;
}

interface AdminRecoveryViewProps {
  initialItems: RecoveryItemDto[];
  initialMeta: PaginationMeta;
  initialFilters: AdminRecoveryFilterState;
  initialError?: string | null;
}

function buildRecoveryQueryString(
  filters: AdminRecoveryFilterState,
  cursor?: string | null,
): string {
  const params = new URLSearchParams();
  params.set('limit', '20');
  params.set('kind', filters.kind || 'all');
  params.set('status', filters.status || 'all');
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (cursor) params.set('cursor', cursor);
  return params.toString();
}

function formatKindLabel(kind: string): string {
  switch (kind) {
    case 'all':
      return 'All categories';
    case 'job':
      return 'Background Jobs';
    case 'outbox':
      return 'Event Outbox';
    case 'webhook':
      return 'Stripe Webhooks';
    case 'payment':
      return 'Payments';
    case 'refund':
      return 'Refunds';
    case 'reservation':
      return 'Reservations';
    case 'assignment':
      return 'Expired Offers';
    case 'custody':
      return 'Held Custody';
    default:
      return kind;
  }
}

export function AdminRecoveryView({
  initialItems,
  initialMeta,
  initialFilters,
  initialError = null,
}: AdminRecoveryViewProps) {
  const [items, setItems] = useState<RecoveryItemDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [filters, setFilters] = useState<AdminRecoveryFilterState>(initialFilters);
  const [activeFilters, setActiveFilters] = useState<AdminRecoveryFilterState>(initialFilters);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(initialError ? { message: initialError } : null);
  const [notice, setNotice] = useState<string | null>(null);

  const [retryTarget, setRetryTarget] = useState<RecoveryItemDto | null>(null);
  const [retryPending, setRetryPending] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState<string>(() => createClientIdempotencyKey());

  const loadQueue = async (
    nextFilters: AdminRecoveryFilterState,
    cursor?: string | null,
    append = false,
  ): Promise<void> => {
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setListError(null);

    try {
      const qs = buildRecoveryQueryString(nextFilters, cursor);
      const response = await apiFetch<RecoveryItemDto[]>(`/api/admin/recovery?${qs}`);
      setItems((prev) => (append ? [...prev, ...response.data] : response.data));
      setMeta(response.meta ?? { nextCursor: null, limit: 20 });
      setActiveFilters(nextFilters);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setListError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setListError({ message: 'Unable to load operational recovery queue right now.' });
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  const handleApplyFilters = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void loadQueue(filters, null, false);
  };

  const handleResetFilters = (): void => {
    const empty: AdminRecoveryFilterState = {
      kind: 'all',
      status: 'all',
      from: '',
      to: '',
    };
    setFilters(empty);
    void loadQueue(empty, null, false);
  };

  const openRetryDialog = (item: RecoveryItemDto): void => {
    setRetryTarget(item);
    setRetryError(null);
    setRetryKey(createClientIdempotencyKey());
  };

  const handleConfirmRetry = async (reason: string): Promise<void> => {
    if (!retryTarget || retryPending) {
      return;
    }
    if (
      retryTarget.kind !== 'job' &&
      retryTarget.kind !== 'outbox' &&
      retryTarget.kind !== 'webhook'
    ) {
      return;
    }

    setRetryPending(true);
    setRetryError(null);

    const payload: RecoveryRetryInput = { reason };

    try {
      const response = await apiFetch<RecoveryRetryResultDto>(
        `/api/admin/recovery/${encodeURIComponent(retryTarget.kind)}/${encodeURIComponent(retryTarget.id)}/retry`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': retryKey,
          },
          body: payload,
        },
      );
      setRetryTarget(null);
      setNotice(
        `Requeued ${response.data.kind} ${response.data.id} (maxAttempts=${response.data.maxAttempts}, audit=${response.data.auditLogId}).`,
      );
      await loadQueue(activeFilters, null, false);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setRetryError(error.message);
        if (error.code === 'LEASE_ACTIVE' || error.code === 'NOT_RETRYABLE') {
          await loadQueue(activeFilters, null, false);
        }
      } else {
        setRetryError('Unable to requeue this recovery work item right now.');
      }
    } finally {
      setRetryPending(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">
            Operations &amp; Worker Hardening · M18
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
            Operations &amp; job recovery
          </h1>
          <p className="text-sm text-[#3C5750]">
            Inspect dead-letter jobs, expired worker leases, failed webhooks, overdue stock
            reservations, payment/refund anomalies, and held delivery custody without overriding
            state invariants.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadQueue(activeFilters, null, false)}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
        >
          <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      {notice ? (
        <div
          role="status"
          className="rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
        >
          {notice}
        </div>
      ) : null}

      <form
        onSubmit={handleApplyFilters}
        className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-2 lg:grid-cols-5"
      >
        <div className="space-y-1">
          <label htmlFor="recovery-kind" className="block text-xs font-medium text-[#3C5750]">
            Category
          </label>
          <select
            id="recovery-kind"
            value={filters.kind}
            onChange={(event) => setFilters((prev) => ({ ...prev, kind: event.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          >
            {RECOVERY_FILTER_KINDS.map((k) => (
              <option key={k} value={k}>
                {formatKindLabel(k)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="recovery-status" className="block text-xs font-medium text-[#3C5750]">
            Status
          </label>
          <select
            id="recovery-status"
            value={filters.status}
            onChange={(event) => setFilters((prev) => ({ ...prev, status: event.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          >
            {RECOVERY_QUEUE_STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>
                {s === 'all' ? 'All operational states' : s}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="recovery-from" className="block text-xs font-medium text-[#3C5750]">
            From date
          </label>
          <input
            id="recovery-from"
            type="date"
            value={filters.from}
            onChange={(event) => setFilters((prev) => ({ ...prev, from: event.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="recovery-to" className="block text-xs font-medium text-[#3C5750]">
            To date
          </label>
          <input
            id="recovery-to"
            type="date"
            value={filters.to}
            onChange={(event) => setFilters((prev) => ({ ...prev, to: event.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          />
        </div>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            disabled={loading}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            Apply
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={handleResetFilters}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm font-medium text-[#142B26] hover:border-[#075E46]"
          >
            Reset
          </button>
        </div>
      </form>

      {listError ? (
        <div className="space-y-3">
          <FormErrorSummary
            title="Could not load recovery queue"
            message={listError.message}
            {...(listError.correlationId ? { correlationId: listError.correlationId } : {})}
          />
          <button
            type="button"
            onClick={() => void loadQueue(activeFilters, null, false)}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
          >
            Try again
          </button>
        </div>
      ) : null}

      {loading && items.length === 0 ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading recovery items">
          {[1, 2, 3].map((row) => (
            <div
              key={row}
              className="h-24 animate-pulse rounded-xl border border-[#D8E4DE] bg-white"
            />
          ))}
        </div>
      ) : null}

      {!loading && items.length === 0 && !listError ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <p className="text-base font-semibold text-[#142B26]">Recovery queue is clear</p>
          <p className="mt-1 text-sm text-[#3C5750]">
            No stuck jobs, dead-letter outbox events, failed webhooks, or unresolved custody/refund
            anomalies match the active filters.
          </p>
        </div>
      ) : null}

      {items.length > 0 ? (
        <>
          <div className="hidden overflow-hidden rounded-xl border border-[#D8E4DE] bg-white lg:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs font-semibold uppercase tracking-wide text-[#3C5750]">
                <tr>
                  <th className="px-4 py-3">Work Item</th>
                  <th className="px-4 py-3">Status &amp; Attempts</th>
                  <th className="px-4 py-3">Error / Lease Detail</th>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E4ECE8]">
                {items.map((item) => (
                  <tr key={`${item.kind}-${item.id}`} className="align-top hover:bg-[#FAFDFB]">
                    <td className="px-4 py-3.5">
                      <p className="font-semibold text-[#142B26]">{item.title}</p>
                      <p className="mt-0.5 text-xs text-[#3C5750]">{item.summary}</p>
                      <p className="mt-1 font-mono text-[11px] text-[#3C5750]">
                        {item.collection} · {item.id}
                        {item.orderNumber ? ` · ${item.orderNumber}` : ''}
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="font-semibold text-[#142B26]">{item.status}</p>
                      {item.attemptCount !== undefined && item.maxAttempts !== undefined ? (
                        <p className="qc-tabular mt-0.5 text-xs text-[#3C5750]">
                          Attempts {item.attemptCount} / {item.maxAttempts}
                        </p>
                      ) : null}
                      {item.leaseActive ? (
                        <p className="mt-0.5 text-xs font-medium text-[#9A3412]">
                          Active worker lease
                        </p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3.5">
                      <p className="font-mono text-xs text-[#142B26]">
                        {item.lastErrorCode ?? '—'}
                      </p>
                      {item.leaseUntil ? (
                        <p className="qc-tabular mt-0.5 text-xs text-[#3C5750]">
                          Lease until {formatOrderTimestamp(item.leaseUntil)}
                        </p>
                      ) : null}
                      {item.resolvedAt ? (
                        <p className="mt-0.5 text-xs text-[#075E46]">
                          Last requeued {formatOrderTimestamp(item.resolvedAt)}
                          {item.resolutionReason ? ` · ${item.resolutionReason}` : ''}
                        </p>
                      ) : null}
                    </td>
                    <td className="qc-tabular whitespace-nowrap px-4 py-3.5 text-xs text-[#3C5750]">
                      {formatOrderTimestamp(item.occurredAt)}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="flex items-center justify-end gap-2">
                        {item.deepLink ? (
                          <Link
                            href={item.deepLink}
                            className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-medium text-[#142B26] hover:border-[#075E46]"
                          >
                            <span>Inspect</span>
                            <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
                          </Link>
                        ) : null}
                        {item.retryable && item.allowedActions.includes('retry_work') ? (
                          <button
                            type="button"
                            onClick={() => openRetryDialog(item)}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#075E46] px-3 text-xs font-semibold text-white hover:bg-[#054936]"
                          >
                            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                            <span>Retry work</span>
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-3 lg:hidden">
            {items.map((item) => (
              <article
                key={`${item.kind}-${item.id}`}
                className="space-y-3 rounded-xl border border-[#D8E4DE] bg-white p-4"
              >
                <div className="space-y-1">
                  <p className="text-xs font-medium text-[#3C5750]">
                    {item.collection} · {item.status}
                    {item.leaseActive ? ' · Active lease' : ''}
                  </p>
                  <p className="text-sm font-semibold text-[#142B26]">{item.title}</p>
                  <p className="text-xs text-[#3C5750]">{item.summary}</p>
                </div>

                <div className="qc-tabular flex flex-wrap items-center justify-between gap-2 text-xs text-[#3C5750]">
                  <span>{formatOrderTimestamp(item.occurredAt)}</span>
                  {item.attemptCount !== undefined && item.maxAttempts !== undefined ? (
                    <span>
                      Attempts {item.attemptCount}/{item.maxAttempts}
                    </span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {item.deepLink ? (
                    <Link
                      href={item.deepLink}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-medium text-[#142B26]"
                    >
                      <span>Inspect</span>
                      <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
                    </Link>
                  ) : null}
                  {item.retryable && item.allowedActions.includes('retry_work') ? (
                    <button
                      type="button"
                      onClick={() => openRetryDialog(item)}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#075E46] px-3 text-xs font-semibold text-white"
                    >
                      <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Retry work</span>
                    </button>
                  ) : null}
                </div>
              </article>
            ))}
          </div>

          {meta.nextCursor ? (
            <div className="flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadQueue(activeFilters, meta.nextCursor, true)}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] bg-white px-5 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
              >
                {loadingMore ? 'Loading more...' : 'Load more items'}
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      <ConfirmActionDialog
        open={Boolean(retryTarget)}
        title="Requeue durable work item"
        entityLabel={retryTarget ? `${retryTarget.title} (${retryTarget.id})` : ''}
        consequence="Requeues this background work item to Pending while preserving its original operationKey and providerIdempotencyKey. Active worker leases remain protected."
        confirmLabel="Queue retry"
        requireReason
        reasonLabel="Operational reason for audit log"
        reasonPlaceholder="e.g. Stripe transient outage cleared after provider health recovery"
        pending={retryPending}
        errorMessage={retryError}
        onCancel={() => {
          if (!retryPending) {
            setRetryTarget(null);
            setRetryError(null);
          }
        }}
        onConfirm={handleConfirmRetry}
      />
    </div>
  );
}
