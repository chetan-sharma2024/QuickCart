'use client';

import { RefreshCw, RotateCcw } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  REFUND_REASON_TYPES,
  REFUND_STATUSES,
  type AdminRefundRetryInput,
  type AdminRefundRetryResultDto,
  type PaginationMeta,
  type RefundViewDto,
} from '@quickcart/contracts';
import { AdminRefundRequestsTab } from '@/components/admin/AdminRefundRequestsTab';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import {
  formatMinorMoney,
  formatOrderTimestamp,
  formatRefundReasonLabel,
} from '@/lib/client/store-format';

export interface AdminRefundsFilterState {
  status: string;
  reasonType: string;
  orderId: string;
  from: string;
  to: string;
}

interface AdminRefundsViewProps {
  initialItems: RefundViewDto[];
  initialMeta: PaginationMeta;
  initialFilters: AdminRefundsFilterState;
  initialError?: string | null;
}

function buildRefundsQueryString(filters: AdminRefundsFilterState, cursor?: string | null): string {
  const params = new URLSearchParams();
  params.set('limit', '20');
  if (filters.status) {
    params.set('status', filters.status);
  }
  if (filters.reasonType) {
    params.set('reasonType', filters.reasonType);
  }
  if (filters.orderId.trim()) {
    params.set('orderId', filters.orderId.trim());
  }
  if (filters.from) {
    params.set('from', filters.from);
  }
  if (filters.to) {
    params.set('to', filters.to);
  }
  if (cursor) {
    params.set('cursor', cursor);
  }
  return params.toString();
}

export function AdminRefundsView({
  initialItems,
  initialMeta,
  initialFilters,
  initialError = null,
}: AdminRefundsViewProps) {
  const [activeTab, setActiveTab] = useState<'requests' | 'ledger'>('requests');
  const [items, setItems] = useState<RefundViewDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [filters, setFilters] = useState<AdminRefundsFilterState>(initialFilters);
  const [activeFilters, setActiveFilters] = useState<AdminRefundsFilterState>(initialFilters);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(initialError ? { message: initialError } : null);
  const [notice, setNotice] = useState<string | null>(null);

  const [retryTarget, setRetryTarget] = useState<RefundViewDto | null>(null);
  const [retryPending, setRetryPending] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState<string>(() => createClientIdempotencyKey());

  const loadRefunds = async (
    nextFilters: AdminRefundsFilterState,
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
      const qs = buildRefundsQueryString(nextFilters, cursor);
      const response = await apiFetch<RefundViewDto[]>(`/api/admin/refunds?${qs}`);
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
        setListError({ message: 'Unable to load refund obligations right now.' });
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  const handleApplyFilters = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void loadRefunds(filters, null, false);
  };

  const handleResetFilters = (): void => {
    const empty: AdminRefundsFilterState = {
      status: '',
      reasonType: '',
      orderId: '',
      from: '',
      to: '',
    };
    setFilters(empty);
    void loadRefunds(empty, null, false);
  };

  const openRetryModal = (refund: RefundViewDto): void => {
    setRetryTarget(refund);
    setRetryError(null);
    setRetryKey(createClientIdempotencyKey());
  };

  const handleConfirmRetry = async (reason: string): Promise<void> => {
    if (!retryTarget || retryPending) {
      return;
    }
    setRetryPending(true);
    setRetryError(null);

    const payload: AdminRefundRetryInput = {
      reason,
      expectedVersion: retryTarget.version,
    };

    try {
      const response = await apiFetch<AdminRefundRetryResultDto>(
        `/api/admin/refunds/${encodeURIComponent(retryTarget.id)}/retry`,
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
        `Queued refund retry job (${response.data.jobId}) at provider operation version v${response.data.refund.providerOperationVersion}.`,
      );
      await loadRefunds(activeFilters, null, false);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setRetryError(error.message);
        if (error.code === 'VERSION_CONFLICT') {
          await loadRefunds(activeFilters, null, false);
        }
      } else {
        setRetryError('Unable to retry this failed refund right now.');
      }
    } finally {
      setRetryPending(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">Finance &amp; Reconciliation · M13</p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
            {activeTab === 'requests' ? 'Manual refund requests' : 'Full refund obligations'}
          </h1>
          <p className="text-sm text-[#3C5750]">
            {activeTab === 'requests'
              ? 'Review every customer refund request manually, inspect uploaded evidence, approve or reject with notes, and settle COD or Stripe refunds.'
              : 'Track automatic full refunds for duplicate or late Stripe payments, inspect failure reasons, and retry failed refunds with fresh Stripe idempotency keys.'}
          </p>
        </div>

        {activeTab === 'ledger' ? (
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadRefunds(activeFilters, null, false)}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        ) : null}
      </div>

      <div
        role="tablist"
        aria-label="Refund management sections"
        className="flex flex-wrap gap-2 border-b border-[#D8E4DE] pb-3"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'requests'}
          onClick={() => setActiveTab('requests')}
          className={`min-h-[42px] rounded-lg px-4 text-sm font-semibold transition-colors ${
            activeTab === 'requests'
              ? 'bg-[#075E46] text-white'
              : 'border border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#075E46]'
          }`}
        >
          Manual Refund Requests
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'ledger'}
          onClick={() => setActiveTab('ledger')}
          className={`min-h-[42px] rounded-lg px-4 text-sm font-semibold transition-colors ${
            activeTab === 'ledger'
              ? 'bg-[#075E46] text-white'
              : 'border border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#075E46]'
          }`}
        >
          Payment &amp; Refund Ledger (Stripe M12/M13)
        </button>
      </div>

      {activeTab === 'requests' ? (
        <AdminRefundRequestsTab initialOrderId={initialFilters.orderId} />
      ) : (
        <>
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
        className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-2 lg:grid-cols-6"
      >
        <div className="space-y-1">
          <label htmlFor="ref-filter-status" className="block text-xs font-medium text-[#3C5750]">
            Refund status
          </label>
          <select
            id="ref-filter-status"
            value={filters.status}
            onChange={(e) => setFilters((prev) => ({ ...prev, status: e.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          >
            <option value="">All statuses</option>
            {REFUND_STATUSES.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="ref-filter-reason" className="block text-xs font-medium text-[#3C5750]">
            Reason type
          </label>
          <select
            id="ref-filter-reason"
            value={filters.reasonType}
            onChange={(e) => setFilters((prev) => ({ ...prev, reasonType: e.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          >
            <option value="">All reasons</option>
            {REFUND_REASON_TYPES.map((reason) => (
              <option key={reason} value={reason}>
                {formatRefundReasonLabel(reason)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="ref-filter-order" className="block text-xs font-medium text-[#3C5750]">
            Order ID
          </label>
          <input
            id="ref-filter-order"
            type="text"
            placeholder="24-char ObjectId"
            value={filters.orderId}
            onChange={(e) => setFilters((prev) => ({ ...prev, orderId: e.target.value }))}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="ref-filter-from" className="block text-xs font-medium text-[#3C5750]">
            From
          </label>
          <input
            id="ref-filter-from"
            type="date"
            value={filters.from}
            onChange={(e) => setFilters((prev) => ({ ...prev, from: e.target.value }))}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="ref-filter-to" className="block text-xs font-medium text-[#3C5750]">
            To
          </label>
          <input
            id="ref-filter-to"
            type="date"
            value={filters.to}
            onChange={(e) => setFilters((prev) => ({ ...prev, to: e.target.value }))}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          />
        </div>

        <div className="flex items-end gap-2">
          <button
            type="submit"
            disabled={loading}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
          >
            Filter
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={handleResetFilters}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm font-medium text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
          >
            Reset
          </button>
        </div>
      </form>

      {listError ? (
        <FormErrorSummary
          title="Unable to load refunds ledger"
          message={listError.message}
          correlationId={listError.correlationId}
        />
      ) : null}

      {!loading && items.length === 0 && !listError ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <RotateCcw aria-hidden="true" className="mx-auto h-8 w-8 text-[#075E46]" />
          <h2 className="mt-3 text-lg font-semibold text-[#142B26]">No refund records found</h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            Full refund obligations appear here automatically whenever duplicate or late online
            payments are detected.
          </p>
        </div>
      ) : null}

      {items.length > 0 ? (
        <>
          <div className="hidden overflow-x-auto rounded-xl border border-[#D8E4DE] bg-white lg:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs font-semibold text-[#3C5750]">
                <tr>
                  <th className="px-4 py-3">Order / Reason</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Amount</th>
                  <th className="px-4 py-3">Stripe Refund / Op</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE]/70">
                {items.map((refund) => (
                  <tr key={refund.id} className="hover:bg-[#F7FAF8]/60">
                    <td className="px-4 py-3">
                      <p className="qc-tabular font-semibold text-[#142B26]">
                        {refund.orderNumber ?? refund.orderId.slice(-8)} ·{' '}
                        {formatRefundReasonLabel(refund.reasonType)}
                      </p>
                      {refund.reason ? (
                        <p className="mt-0.5 max-w-xs text-xs text-[#3C5750]">{refund.reason}</p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 font-semibold ${
                          refund.status === 'Refunded'
                            ? 'bg-[#ECFDF3] text-[#16794B]'
                            : refund.status === 'RefundFailed'
                              ? 'bg-[#FEF3F2] text-[#B42318]'
                              : 'bg-[#FEF6EE] text-[#8A4A00]'
                        }`}
                      >
                        {refund.status}
                      </span>
                      {refund.failureReason ? (
                        <p className="mt-1 max-w-xs text-[#B42318]">{refund.failureReason}</p>
                      ) : null}
                    </td>
                    <td className="qc-tabular px-4 py-3 font-semibold text-[#142B26]">
                      {formatMinorMoney(refund.amountMinor, refund.currency)}
                    </td>
                    <td className="qc-tabular px-4 py-3 text-xs text-[#3C5750]">
                      <p>
                        Op v{refund.providerOperationVersion} (doc v{refund.version})
                      </p>
                      <p>{refund.providerRefundId ?? 'Awaiting Stripe ID'}</p>
                      {refund.priorProviderOperations.length > 0 ? (
                        <p className="text-[#8A4A00]">
                          {refund.priorProviderOperations.length} prior failed attempt
                          {refund.priorProviderOperations.length === 1 ? '' : 's'}
                        </p>
                      ) : null}
                    </td>
                    <td className="qc-tabular px-4 py-3 text-xs text-[#3C5750]">
                      {formatOrderTimestamp(refund.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {refund.status === 'RefundFailed' ? (
                        <button
                          type="button"
                          onClick={() => openRetryModal(refund)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#B42318] bg-white px-3 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
                        >
                          <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>Retry refund</span>
                        </button>
                      ) : (
                        <span className="text-xs text-[#667D77]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="space-y-3 lg:hidden">
            {items.map((refund) => (
              <li
                key={refund.id}
                className="space-y-2 rounded-xl border border-[#D8E4DE] bg-white p-4 text-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="qc-tabular font-semibold text-[#142B26]">
                      {refund.orderNumber ?? refund.orderId.slice(-8)} ·{' '}
                      {formatRefundReasonLabel(refund.reasonType)}
                    </p>
                    <p className="text-xs text-[#3C5750]">
                      {refund.status} · Op v{refund.providerOperationVersion}
                    </p>
                  </div>
                  <p className="qc-tabular font-semibold text-[#142B26]">
                    {formatMinorMoney(refund.amountMinor, refund.currency)}
                  </p>
                </div>
                {refund.failureReason ? (
                  <p className="text-xs text-[#B42318]">{refund.failureReason}</p>
                ) : null}
                <div className="flex items-center justify-between pt-1 text-xs text-[#3C5750]">
                  <span className="qc-tabular">{formatOrderTimestamp(refund.createdAt)}</span>
                  {refund.status === 'RefundFailed' ? (
                    <button
                      type="button"
                      onClick={() => openRetryModal(refund)}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#B42318] bg-white px-3 text-xs font-semibold text-[#B42318]"
                    >
                      Retry refund
                    </button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {meta.nextCursor ? (
        <div className="flex justify-center">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void loadRefunds(activeFilters, meta.nextCursor, true)}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] bg-white px-5 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            {loadingMore ? 'Loading more...' : 'Load more refunds'}
          </button>
        </div>
      ) : null}

      <ConfirmActionDialog
        open={Boolean(retryTarget)}
        title="Retry failed Stripe refund"
        entityLabel={
          retryTarget
            ? `${retryTarget.orderNumber ?? retryTarget.orderId} · ${formatMinorMoney(retryTarget.amountMinor, retryTarget.currency)}`
            : ''
        }
        consequence="Moves this RefundFailed obligation back to RefundPending, increments providerOperationVersion to generate a fresh Stripe refund idempotency key, and preserves prior failure history."
        confirmLabel="Queue refund retry"
        destructive
        requireReason
        reasonLabel="Retry authorization reason"
        reasonPlaceholder="e.g., Transient Stripe outage resolved; re-submitting full excess-payment refund"
        pending={retryPending}
        errorMessage={retryError}
        onCancel={() => {
          if (!retryPending) {
            setRetryTarget(null);
          }
        }}
        onConfirm={handleConfirmRetry}
      />
        </>
      )}
    </div>
  );
}
