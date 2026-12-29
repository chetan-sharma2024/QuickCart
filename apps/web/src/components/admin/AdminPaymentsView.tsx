'use client';

import { CreditCard, RefreshCw, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  ATTEMPT_STATUSES,
  PAYMENT_METHODS,
  type AdminPaymentReconcileInput,
  type AdminPaymentReconcileResultDto,
  type AttemptStatus,
  type PaginationMeta,
  type PaymentMethod,
  type PaymentViewDto,
} from '@quickcart/contracts';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { createClientIdempotencyKey } from '@/lib/client/checkout-draft';
import {
  formatMinorMoney,
  formatOrderTimestamp,
  formatPaymentAttemptStatusLabel,
  formatPaymentMethodLabel,
} from '@/lib/client/store-format';

export interface AdminPaymentsFilterState {
  method: string;
  status: string;
  orderId: string;
  from: string;
  to: string;
}

interface AdminPaymentsViewProps {
  initialItems: PaymentViewDto[];
  initialMeta: PaginationMeta;
  initialFilters: AdminPaymentsFilterState;
  initialError?: string | null;
}

function buildPaymentsQueryString(
  filters: AdminPaymentsFilterState,
  cursor?: string | null,
): string {
  const params = new URLSearchParams();
  params.set('limit', '20');
  if (filters.method) {
    params.set('method', filters.method);
  }
  if (filters.status) {
    params.set('status', filters.status);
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

function canReconcilePayment(payment: PaymentViewDto): boolean {
  if (payment.method !== 'stripe') {
    return false;
  }
  if (!payment.providerSessionId && !payment.providerPaymentIntentId) {
    return false;
  }
  return payment.status !== 'Paid';
}

export function AdminPaymentsView({
  initialItems,
  initialMeta,
  initialFilters,
  initialError = null,
}: AdminPaymentsViewProps) {
  const [items, setItems] = useState<PaymentViewDto[]>(initialItems);
  const [meta, setMeta] = useState<PaginationMeta>(initialMeta);
  const [filters, setFilters] = useState<AdminPaymentsFilterState>(initialFilters);
  const [activeFilters, setActiveFilters] = useState<AdminPaymentsFilterState>(initialFilters);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(initialError ? { message: initialError } : null);
  const [notice, setNotice] = useState<string | null>(null);

  const [reconcileTarget, setReconcileTarget] = useState<PaymentViewDto | null>(null);
  const [reconcilePending, setReconcilePending] = useState(false);
  const [reconcileError, setReconcileError] = useState<string | null>(null);
  const [reconcileKey, setReconcileKey] = useState<string>(() => createClientIdempotencyKey());

  const loadPayments = async (
    nextFilters: AdminPaymentsFilterState,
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
      const qs = buildPaymentsQueryString(nextFilters, cursor);
      const response = await apiFetch<PaymentViewDto[]>(`/api/admin/payments?${qs}`);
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
        setListError({ message: 'Unable to load payment records right now.' });
      }
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  };

  const handleApplyFilters = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void loadPayments(filters, null, false);
  };

  const handleResetFilters = (): void => {
    const empty: AdminPaymentsFilterState = {
      method: '',
      status: '',
      orderId: '',
      from: '',
      to: '',
    };
    setFilters(empty);
    void loadPayments(empty, null, false);
  };

  const openReconcileModal = (payment: PaymentViewDto): void => {
    setReconcileTarget(payment);
    setReconcileError(null);
    setReconcileKey(createClientIdempotencyKey());
  };

  const handleConfirmReconcile = async (reason: string): Promise<void> => {
    if (!reconcileTarget || reconcilePending) {
      return;
    }
    setReconcilePending(true);
    setReconcileError(null);

    const payload: AdminPaymentReconcileInput = {
      reason,
      expectedVersion: reconcileTarget.version,
    };

    try {
      const response = await apiFetch<AdminPaymentReconcileResultDto>(
        `/api/admin/payments/${encodeURIComponent(reconcileTarget.id)}/reconcile`,
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': reconcileKey,
          },
          body: payload,
        },
      );
      setReconcileTarget(null);
      setNotice(
        `Queued Stripe payment reconciliation (job ${response.data.jobId}) for attempt #${response.data.payment.attemptNumber}.`,
      );
      await loadPayments(activeFilters, null, false);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setReconcileError(error.message);
        if (error.code === 'VERSION_CONFLICT') {
          await loadPayments(activeFilters, null, false);
        }
      } else {
        setReconcileError('Unable to queue Stripe reconciliation right now.');
      }
    } finally {
      setReconcilePending(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">Finance &amp; Reconciliation · M12</p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">Payment attempts</h1>
          <p className="text-sm text-[#3C5750]">
            Inspect Cash on Delivery and Stripe attempts, verify settlement status, and queue Stripe
            reconciliation checks when webhooks are delayed.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadPayments(activeFilters, null, false)}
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
        className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-2 lg:grid-cols-6"
      >
        <div className="space-y-1">
          <label htmlFor="pay-filter-method" className="block text-xs font-medium text-[#3C5750]">
            Method
          </label>
          <select
            id="pay-filter-method"
            value={filters.method}
            onChange={(e) => setFilters((prev) => ({ ...prev, method: e.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          >
            <option value="">All methods</option>
            {PAYMENT_METHODS.map((method: PaymentMethod) => (
              <option key={method} value={method}>
                {formatPaymentMethodLabel(method)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="pay-filter-status" className="block text-xs font-medium text-[#3C5750]">
            Attempt status
          </label>
          <select
            id="pay-filter-status"
            value={filters.status}
            onChange={(e) => setFilters((prev) => ({ ...prev, status: e.target.value }))}
            className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          >
            <option value="">All statuses</option>
            {ATTEMPT_STATUSES.map((status: AttemptStatus) => (
              <option key={status} value={status}>
                {formatPaymentAttemptStatusLabel(status)}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="pay-filter-order" className="block text-xs font-medium text-[#3C5750]">
            Order ID
          </label>
          <input
            id="pay-filter-order"
            type="text"
            placeholder="24-char ObjectId"
            value={filters.orderId}
            onChange={(e) => setFilters((prev) => ({ ...prev, orderId: e.target.value }))}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="pay-filter-from" className="block text-xs font-medium text-[#3C5750]">
            From
          </label>
          <input
            id="pay-filter-from"
            type="date"
            value={filters.from}
            onChange={(e) => setFilters((prev) => ({ ...prev, from: e.target.value }))}
            className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
          />
        </div>

        <div className="space-y-1">
          <label htmlFor="pay-filter-to" className="block text-xs font-medium text-[#3C5750]">
            To
          </label>
          <input
            id="pay-filter-to"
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
          title="Unable to load payments ledger"
          message={listError.message}
          correlationId={listError.correlationId}
        />
      ) : null}

      {!loading && items.length === 0 && !listError ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <CreditCard aria-hidden="true" className="mx-auto h-8 w-8 text-[#075E46]" />
          <h2 className="mt-3 text-lg font-semibold text-[#142B26]">No payment attempts found</h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            Adjust your filter criteria or check back once customers place orders.
          </p>
        </div>
      ) : null}

      {items.length > 0 ? (
        <>
          <div className="hidden overflow-x-auto rounded-xl border border-[#D8E4DE] bg-white lg:block">
            <table className="w-full border-collapse text-left text-sm">
              <thead className="border-b border-[#D8E4DE] bg-[#F7FAF8] text-xs font-semibold text-[#3C5750]">
                <tr>
                  <th className="px-4 py-3">Order / Attempt</th>
                  <th className="px-4 py-3">Method</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Amount</th>
                  <th className="px-4 py-3">Stripe References</th>
                  <th className="px-4 py-3">Created</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE]/70">
                {items.map((payment) => (
                  <tr key={payment.id} className="hover:bg-[#F7FAF8]/60">
                    <td className="px-4 py-3">
                      <p className="qc-tabular font-semibold text-[#142B26]">
                        {payment.orderNumber ?? payment.orderId.slice(-8)} · #
                        {payment.attemptNumber}
                      </p>
                      <p className="qc-tabular text-xs text-[#3C5750]">
                        {payment.isPrimary ? 'Primary settlement' : 'Attempt record'} · v
                        {payment.version}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs font-medium text-[#142B26]">
                      {formatPaymentMethodLabel(payment.method)}
                    </td>
                    <td className="px-4 py-3 text-xs font-semibold text-[#142B26]">
                      <span>{formatPaymentAttemptStatusLabel(payment.status)}</span>
                      {payment.failureReason ? (
                        <p className="mt-0.5 max-w-xs font-normal text-[#B42318]">
                          {payment.failureReason}
                        </p>
                      ) : null}
                    </td>
                    <td className="qc-tabular px-4 py-3 font-semibold text-[#142B26]">
                      {formatMinorMoney(payment.amountMinor, payment.currency)}
                    </td>
                    <td className="qc-tabular px-4 py-3 text-xs text-[#3C5750]">
                      {payment.providerSessionId ? (
                        <p className="truncate max-w-[180px]" title={payment.providerSessionId}>
                          CS: {payment.providerSessionId}
                        </p>
                      ) : null}
                      {payment.providerPaymentIntentId ? (
                        <p
                          className="truncate max-w-[180px]"
                          title={payment.providerPaymentIntentId}
                        >
                          PI: {payment.providerPaymentIntentId}
                        </p>
                      ) : null}
                      {!payment.providerSessionId && !payment.providerPaymentIntentId ? '—' : null}
                    </td>
                    <td className="qc-tabular px-4 py-3 text-xs text-[#3C5750]">
                      {formatOrderTimestamp(payment.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {canReconcilePayment(payment) ? (
                        <button
                          type="button"
                          onClick={() => openReconcileModal(payment)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#075E46] bg-white px-3 text-xs font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
                        >
                          <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>Reconcile</span>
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
            {items.map((payment) => (
              <li
                key={payment.id}
                className="space-y-2 rounded-xl border border-[#D8E4DE] bg-white p-4 text-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="qc-tabular font-semibold text-[#142B26]">
                      {payment.orderNumber ?? payment.orderId.slice(-8)} · Attempt #
                      {payment.attemptNumber}
                    </p>
                    <p className="text-xs text-[#3C5750]">
                      {formatPaymentMethodLabel(payment.method)} ·{' '}
                      {formatPaymentAttemptStatusLabel(payment.status)}
                    </p>
                  </div>
                  <p className="qc-tabular font-semibold text-[#142B26]">
                    {formatMinorMoney(payment.amountMinor, payment.currency)}
                  </p>
                </div>
                {payment.failureReason ? (
                  <p className="text-xs text-[#B42318]">{payment.failureReason}</p>
                ) : null}
                <div className="flex items-center justify-between pt-1 text-xs text-[#3C5750]">
                  <span className="qc-tabular">{formatOrderTimestamp(payment.createdAt)}</span>
                  {canReconcilePayment(payment) ? (
                    <button
                      type="button"
                      onClick={() => openReconcileModal(payment)}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#075E46] bg-white px-3 text-xs font-semibold text-[#075E46]"
                    >
                      Reconcile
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
            onClick={() => void loadPayments(activeFilters, meta.nextCursor, true)}
            className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] bg-white px-5 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            {loadingMore ? 'Loading more...' : 'Load more attempts'}
          </button>
        </div>
      ) : null}

      <ConfirmActionDialog
        open={Boolean(reconcileTarget)}
        title="Reconcile Stripe payment attempt"
        entityLabel={
          reconcileTarget
            ? `${reconcileTarget.orderNumber ?? reconcileTarget.orderId} · Attempt #${reconcileTarget.attemptNumber}`
            : ''
        }
        consequence="Queues a durable server-side PaymentReconcile job that fetches authoritative Checkout Session and PaymentIntent state from Stripe and settles or quarantines/refunds safely."
        confirmLabel="Queue Stripe reconcile"
        requireReason
        reasonLabel="Reconciliation reason"
        reasonPlaceholder="e.g., Customer reported card charge but webhook not yet received"
        pending={reconcilePending}
        errorMessage={reconcileError}
        onCancel={() => {
          if (!reconcilePending) {
            setReconcileTarget(null);
          }
        }}
        onConfirm={handleConfirmReconcile}
      />
    </div>
  );
}
