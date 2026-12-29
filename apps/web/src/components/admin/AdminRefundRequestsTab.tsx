'use client';

import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  REFUND_REQUEST_REASON_LABELS,
  REFUND_REQUEST_STATUS_LABELS,
  type AdminRefundRequestsCountsDto,
  type AdminRefundRequestsListDto,
  type RefundRequestDto,
  type RefundRequestStatus,
} from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import {
  formatMinorMoney,
  formatOrderTimestamp,
  formatPaymentMethodLabel,
} from '@/lib/client/store-format';

type FilterStatus = 'ALL' | RefundRequestStatus;

const STATUS_TABS: ReadonlyArray<{ key: FilterStatus; label: string }> = [
  { key: 'PENDING', label: 'Pending Review' },
  { key: 'APPROVED', label: 'Approved' },
  { key: 'REFUNDED', label: 'Refunded' },
  { key: 'REJECTED', label: 'Rejected' },
  { key: 'ALL', label: 'All' },
];

const EMPTY_COUNTS: AdminRefundRequestsCountsDto = {
  ALL: 0,
  PENDING: 0,
  APPROVED: 0,
  REJECTED: 0,
  REFUNDED: 0,
};

function getStatusBadgeClasses(status: RefundRequestStatus): string {
  switch (status) {
    case 'REFUNDED':
      return 'border-[#B7E4C7] bg-[#ECFDF3] text-[#16794B]';
    case 'APPROVED':
      return 'border-[#A6D8C5] bg-[#EBF5F0] text-[#075E46]';
    case 'REJECTED':
      return 'border-[#F3C5C1] bg-[#FEF3F2] text-[#B42318]';
    case 'PENDING':
    default:
      return 'border-[#F6D3A8] bg-[#FEF6EE] text-[#8A4A00]';
  }
}

interface AdminRefundRequestsTabProps {
  initialOrderId?: string;
}

export function AdminRefundRequestsTab({ initialOrderId = '' }: AdminRefundRequestsTabProps) {
  const [statusFilter, setStatusFilter] = useState<FilterStatus>(
    initialOrderId ? 'ALL' : 'PENDING',
  );
  const [searchInput, setSearchInput] = useState('');
  const [activeSearch, setActiveSearch] = useState('');
  const [orderIdFilter, setOrderIdFilter] = useState(initialOrderId);

  const [items, setItems] = useState<RefundRequestDto[]>([]);
  const [counts, setCounts] = useState<AdminRefundRequestsCountsDto>(EMPTY_COUNTS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ message: string; correlationId?: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [previewImage, setPreviewImage] = useState<{ url: string; label: string } | null>(null);

  // Approve / Mark Refunded dialog state
  const [approveTarget, setApproveTarget] = useState<RefundRequestDto | null>(null);
  const [approveAmountMajor, setApproveAmountMajor] = useState('');
  const [markRefunded, setMarkRefunded] = useState(true);
  const [approveAdminNote, setApproveAdminNote] = useState('');
  const [paymentRefundRef, setPaymentRefundRef] = useState('');
  const [approvePending, setApprovePending] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);

  // Reject dialog state
  const [rejectTarget, setRejectTarget] = useState<RefundRequestDto | null>(null);
  const [rejectAdminNote, setRejectAdminNote] = useState('');
  const [rejectPending, setRejectPending] = useState(false);
  const [rejectError, setRejectError] = useState<string | null>(null);

  const loadList = useCallback(
    async (
      nextStatus: FilterStatus,
      nextSearch: string,
      nextOrderId: string,
      signal?: AbortSignal,
    ): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        params.set('limit', '50');
        if (nextStatus !== 'ALL') {
          params.set('status', nextStatus);
        }
        if (nextSearch.trim()) {
          params.set('search', nextSearch.trim());
        }
        if (nextOrderId.trim()) {
          params.set('orderId', nextOrderId.trim());
        }
        const response = await apiFetch<AdminRefundRequestsListDto>(
          `/api/admin/refund-requests?${params.toString()}`,
          signal ? { signal } : {},
        );
        setItems(response.data.items);
        setCounts(response.data.counts);
      } catch (err: unknown) {
        if (signal?.aborted) {
          return;
        }
        if (err instanceof ApiRequestError) {
          setError({
            message: err.message,
            ...(err.correlationId ? { correlationId: err.correlationId } : {}),
          });
        } else {
          setError({ message: 'Unable to load manual refund requests right now.' });
        }
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadList(statusFilter, activeSearch, orderIdFilter, controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [loadList, statusFilter, activeSearch, orderIdFilter]);

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setActiveSearch(searchInput.trim());
  };

  const openApproveDialog = (req: RefundRequestDto, forceMarkRefunded: boolean): void => {
    const baseMinor = req.approvedAmountMinor ?? req.requestedAmountMinor;
    setApproveTarget(req);
    setApproveAmountMajor((baseMinor / 100).toFixed(2));
    setMarkRefunded(forceMarkRefunded);
    setApproveAdminNote(req.adminNote ?? '');
    setPaymentRefundRef(req.paymentRefundRef ?? '');
    setApproveError(null);
  };

  const handleConfirmApprove = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!approveTarget || approvePending) {
      return;
    }

    setApproveError(null);
    const parsedMajor = Number(approveAmountMajor);
    if (!Number.isFinite(parsedMajor) || parsedMajor <= 0) {
      setApproveError('Enter a valid positive refund amount.');
      return;
    }
    const approvedAmountMinor = Math.round(parsedMajor * 100);
    const maxMinor =
      approveTarget.orderSnapshot?.remainingRefundableMinor ?? approveTarget.orderTotalMinor;
    if (approvedAmountMinor > maxMinor) {
      setApproveError(
        `Approved amount cannot exceed remaining refundable balance (${formatMinorMoney(maxMinor, approveTarget.currency)}).`,
      );
      return;
    }

    setApprovePending(true);
    try {
      const payload: {
        markRefunded: boolean;
        approvedAmountMinor: number;
        expectedVersion: number;
        adminNote?: string;
        paymentRefundRef?: string;
      } = {
        markRefunded,
        approvedAmountMinor,
        expectedVersion: approveTarget.version,
      };
      if (approveAdminNote.trim().length > 0) {
        payload.adminNote = approveAdminNote.trim();
      }
      if (paymentRefundRef.trim().length > 0) {
        payload.paymentRefundRef = paymentRefundRef.trim();
      }

      const response = await apiFetch<RefundRequestDto>(
        `/api/admin/refund-requests/${encodeURIComponent(approveTarget.id)}/approve`,
        {
          method: 'POST',
          body: payload,
        },
      );
      const updated = response.data;
      setApproveTarget(null);
      setNotice(
        updated.status === 'REFUNDED'
          ? `Order ${updated.orderNumber} refund (${formatMinorMoney(updated.approvedAmountMinor ?? updated.requestedAmountMinor, updated.currency)}) marked Refunded${updated.paymentRefundRef ? ` · Ref ${updated.paymentRefundRef}` : ''}.`
          : `Order ${updated.orderNumber} refund request approved and queued for manual payout.`,
      );
      await loadList(statusFilter, activeSearch, orderIdFilter);
    } catch (err: unknown) {
      if (err instanceof ApiRequestError) {
        setApproveError(err.message);
        if (err.code === 'VERSION_CONFLICT') {
          await loadList(statusFilter, activeSearch, orderIdFilter);
        }
      } else {
        setApproveError('Unable to approve this refund request right now.');
      }
    } finally {
      setApprovePending(false);
    }
  };

  const openRejectDialog = (req: RefundRequestDto): void => {
    setRejectTarget(req);
    setRejectAdminNote('');
    setRejectError(null);
  };

  const handleConfirmReject = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!rejectTarget || rejectPending) {
      return;
    }

    const trimmedNote = rejectAdminNote.trim();
    if (trimmedNote.length < 5) {
      setRejectError('Please provide a rejection reason (at least 5 characters).');
      return;
    }

    setRejectError(null);
    setRejectPending(true);
    try {
      const response = await apiFetch<RefundRequestDto>(
        `/api/admin/refund-requests/${encodeURIComponent(rejectTarget.id)}/reject`,
        {
          method: 'POST',
          body: {
            adminNote: trimmedNote,
            expectedVersion: rejectTarget.version,
          },
        },
      );
      setRejectTarget(null);
      setNotice(`Refund request for ${response.data.orderNumber} has been rejected.`);
      await loadList(statusFilter, activeSearch, orderIdFilter);
    } catch (err: unknown) {
      if (err instanceof ApiRequestError) {
        setRejectError(err.message);
        if (err.code === 'VERSION_CONFLICT') {
          await loadList(statusFilter, activeSearch, orderIdFilter);
        }
      } else {
        setRejectError('Unable to reject this refund request right now.');
      }
    } finally {
      setRejectPending(false);
    }
  };

  return (
    <div className="space-y-5">
      {notice ? (
        <div
          role="status"
          className="flex items-start justify-between gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{notice}</p>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-xs font-semibold text-[#0E4E31] hover:underline"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {/* Status tabs & search */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Refund request status">
          {STATUS_TABS.map((tab) => {
            const active = statusFilter === tab.key;
            const count = counts[tab.key];
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setStatusFilter(tab.key)}
                className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors ${
                  active
                    ? 'border-[#075E46] bg-[#075E46] text-white'
                    : 'border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#075E46]'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`qc-tabular rounded px-1.5 py-0.5 text-[11px] ${
                    active ? 'bg-white/20 text-white' : 'bg-[#F0F5F2] text-[#3C5750]'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#667D77]"
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Order # or customer"
                aria-label="Search refund requests"
                className="min-h-[40px] w-52 rounded-lg border border-[#D8E4DE] bg-white pl-9 pr-3 text-xs text-[#142B26] placeholder:text-[#667D77]"
              />
            </div>
            <button
              type="submit"
              className="inline-flex min-h-[40px] items-center rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              Search
            </button>
          </form>

          {orderIdFilter ? (
            <button
              type="button"
              onClick={() => setOrderIdFilter('')}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-[#A6D8C5] bg-[#EBF5F0] px-2.5 text-xs font-medium text-[#075E46]"
            >
              <span className="qc-tabular">Order: {orderIdFilter.slice(-8)}</span>
              <X aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          ) : null}

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadList(statusFilter, activeSearch, orderIdFilter)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#075E46] bg-white px-3 text-xs font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            <RefreshCw aria-hidden="true" className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error ? (
        <FormErrorSummary
          title="Unable to load manual refund requests"
          message={error.message}
          correlationId={error.correlationId}
        />
      ) : null}

      {loading && items.length === 0 ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-[#D8E4DE] bg-white p-10 text-sm text-[#3C5750]">
          <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-[#075E46]" />
          <span>Loading manual refund requests...</span>
        </div>
      ) : !loading && items.length === 0 && !error ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-10 text-center">
          <RotateCcw aria-hidden="true" className="mx-auto h-8 w-8 text-[#075E46]" />
          <h2 className="mt-3 text-base font-semibold text-[#142B26]">No refund requests found</h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            {statusFilter === 'PENDING'
              ? 'No customer refund requests are waiting for manual review.'
              : 'Try switching status tabs or clearing your search filter.'}
          </p>
        </div>
      ) : (
        <ul className="space-y-4">
          {items.map((req) => {
            const snap = req.orderSnapshot;
            return (
              <li
                key={req.id}
                className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5"
              >
                {/* Header */}
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#D8E4DE] pb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/admin/orders/${encodeURIComponent(req.orderId)}`}
                        className="qc-tabular inline-flex items-center gap-1 text-base font-semibold text-[#075E46] hover:underline"
                      >
                        <span>{req.orderNumber}</span>
                        <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                      </Link>
                      <span
                        className={`inline-block rounded-md border px-2 py-0.5 text-xs font-semibold ${getStatusBadgeClasses(req.status)}`}
                      >
                        {REFUND_REQUEST_STATUS_LABELS[req.status]}
                      </span>
                      <span className="rounded-md border border-[#D8E4DE] bg-[#F7FAF8] px-2 py-0.5 text-xs font-medium text-[#142B26]">
                        {formatPaymentMethodLabel(req.paymentMethod)}
                      </span>
                      <span className="qc-tabular text-xs text-[#667D77]">v{req.version}</span>
                    </div>
                    <p className="text-xs text-[#3C5750]">
                      <span className="font-semibold text-[#142B26]">{req.customerName}</span>
                      {req.customerEmail ? ` · ${req.customerEmail}` : ''} · Submitted{' '}
                      <span className="qc-tabular">{formatOrderTimestamp(req.createdAt)}</span>
                    </p>
                  </div>

                  <div className="text-right">
                    <p className="qc-tabular text-lg font-semibold text-[#142B26]">
                      {formatMinorMoney(
                        req.approvedAmountMinor ?? req.requestedAmountMinor,
                        req.currency,
                      )}
                    </p>
                    <p className="qc-tabular text-xs text-[#3C5750]">
                      {req.approvedAmountMinor ? 'Approved' : 'Requested'} · Order paid{' '}
                      {formatMinorMoney(req.orderTotalMinor, req.currency)}
                    </p>
                  </div>
                </div>

                {/* Details grid */}
                <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
                  <div className="space-y-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#142B26]">
                        Reason: {REFUND_REQUEST_REASON_LABELS[req.reason]}
                      </span>
                      <span className="text-[#3C5750]">
                        · {req.isFullOrder ? 'Full order refund' : `${req.items.length} item(s)`}
                      </span>
                    </div>

                    <div className="rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#3C5750]">
                        Customer note
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-sm text-[#142B26]">{req.note}</p>
                    </div>

                    {req.items.length > 0 ? (
                      <div className="rounded-lg border border-[#D8E4DE] bg-white p-3">
                        <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#3C5750]">
                          {req.isFullOrder ? 'Order items' : 'Affected items'}
                        </p>
                        <ul className="space-y-1">
                          {req.items.map((item) => (
                            <li
                              key={`${req.id}-${item.productId}`}
                              className="flex items-center justify-between gap-2 text-xs"
                            >
                              <span className="truncate font-medium text-[#142B26]">
                                {item.quantity} × {item.title}
                              </span>
                              <span className="qc-tabular shrink-0 text-[#3C5750]">
                                {formatMinorMoney(item.lineTotalMinor, req.currency)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}

                    {req.evidenceImages.length > 0 ? (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-[#3C5750]">
                          Photo evidence ({req.evidenceImages.length})
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {req.evidenceImages.map((img, idx) => (
                            <button
                              key={img.imagePublicId}
                              type="button"
                              onClick={() =>
                                setPreviewImage({
                                  url: img.imageUrl,
                                  label: `${req.orderNumber} evidence photo ${idx + 1}`,
                                })
                              }
                              className="overflow-hidden rounded-lg border border-[#D8E4DE] bg-white hover:border-[#075E46]"
                            >
                              <img
                                src={img.imageUrl}
                                alt={`${req.orderNumber} evidence ${idx + 1}`}
                                className="h-20 w-20 object-cover"
                              />
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-[#667D77]">No evidence photos attached.</p>
                    )}
                  </div>

                  {/* Snapshot + Ledger + Admin response */}
                  <div className="space-y-3 text-xs">
                    {snap ? (
                      <dl className="space-y-1.5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3">
                        <div className="flex justify-between gap-2">
                          <dt className="text-[#3C5750]">Payment status</dt>
                          <dd className="font-semibold text-[#142B26]">{snap.paymentStatus}</dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="text-[#3C5750]">Order paid total</dt>
                          <dd className="qc-tabular font-semibold text-[#142B26]">
                            {formatMinorMoney(snap.orderTotalMinor, req.currency)}
                          </dd>
                        </div>
                        {snap.couponCode ? (
                          <div className="flex justify-between gap-2 text-[#075E46]">
                            <dt>Coupon ({snap.couponCode})</dt>
                            <dd className="qc-tabular font-medium">
                              −{formatMinorMoney(snap.couponDiscountMinor ?? 0, req.currency)}
                            </dd>
                          </div>
                        ) : null}
                        {snap.globalDiscountMinor && snap.globalDiscountMinor > 0 ? (
                          <div className="flex justify-between gap-2 text-[#075E46]">
                            <dt>Offer ({snap.globalOfferName ?? 'Campaign'})</dt>
                            <dd className="qc-tabular font-medium">
                              −{formatMinorMoney(snap.globalDiscountMinor, req.currency)}
                            </dd>
                          </div>
                        ) : null}
                        {snap.productDiscountMinor && snap.productDiscountMinor > 0 ? (
                          <div className="flex justify-between gap-2 text-[#075E46]">
                            <dt>Product offers</dt>
                            <dd className="qc-tabular font-medium">
                              −{formatMinorMoney(snap.productDiscountMinor, req.currency)}
                            </dd>
                          </div>
                        ) : null}
                        <div className="flex justify-between gap-2 border-t border-[#D8E4DE] pt-1.5">
                          <dt className="text-[#3C5750]">Already refunded</dt>
                          <dd className="qc-tabular font-medium text-[#142B26]">
                            {formatMinorMoney(snap.alreadyRefundedMinor, req.currency)}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt className="font-medium text-[#142B26]">Remaining refundable</dt>
                          <dd className="qc-tabular font-semibold text-[#075E46]">
                            {formatMinorMoney(snap.remainingRefundableMinor, req.currency)}
                          </dd>
                        </div>
                      </dl>
                    ) : null}

                    {req.stripeRefundError ? (
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-lg border border-[#F6D3A8] bg-[#FEF6EE] p-2.5 text-xs text-[#7C4100]"
                      >
                        <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                        <div>
                          <p className="font-semibold">Stripe refund attempt notice</p>
                          <p className="mt-0.5">{req.stripeRefundError}</p>
                        </div>
                      </div>
                    ) : null}

                    {req.paymentRefundRef || req.ledgerEntryId ? (
                      <div className="rounded-lg border border-[#D8E4DE] bg-white p-2.5 text-[11px] text-[#3C5750]">
                        {req.paymentRefundRef ? (
                          <p className="qc-tabular">
                            Payout / Refund ref:{' '}
                            <span className="font-mono font-semibold text-[#142B26]">
                              {req.paymentRefundRef}
                            </span>
                          </p>
                        ) : null}
                        {req.ledgerEntryId ? (
                          <p className="qc-tabular mt-0.5">
                            Ledger Entry ID:{' '}
                            <span className="font-mono font-medium text-[#142B26]">
                              {req.ledgerEntryId}
                            </span>
                          </p>
                        ) : null}
                        {req.refundedAt ? (
                          <p className="qc-tabular mt-0.5">
                            Refunded: {formatOrderTimestamp(req.refundedAt)}
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    {req.adminNote ? (
                      <div
                        className={`rounded-lg border p-2.5 text-xs ${
                          req.status === 'REJECTED'
                            ? 'border-[#F3C5C1] bg-[#FEF3F2] text-[#7A1B14]'
                            : 'border-[#B7E4C7] bg-[#ECFDF3] text-[#0E4E31]'
                        }`}
                      >
                        <p className="font-semibold">Admin note</p>
                        <p className="mt-0.5 whitespace-pre-wrap">{req.adminNote}</p>
                        {req.reviewedAt ? (
                          <p className="qc-tabular mt-1 text-[11px] opacity-80">
                            Reviewed {formatOrderTimestamp(req.reviewedAt)}
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>

                {/* Actions footer */}
                {req.status === 'PENDING' || req.status === 'APPROVED' ? (
                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[#D8E4DE] pt-3">
                    {req.status === 'PENDING' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => openRejectDialog(req)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#F3C5C1] bg-white px-3.5 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
                        >
                          <XCircle aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>Reject Request</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openApproveDialog(req, true)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#075E46] px-4 text-xs font-semibold text-white hover:bg-[#054936]"
                        >
                          <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                          <span>Approve &amp; Process Refund</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openApproveDialog(req, true)}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#075E46] px-4 text-xs font-semibold text-white hover:bg-[#054936]"
                      >
                        <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>Mark Refunded</span>
                      </button>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {/* Approve / Mark Refunded Modal */}
      {approveTarget ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Approve and process manual refund"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <form
            onSubmit={(event) => void handleConfirmApprove(event)}
            className="w-full max-w-lg space-y-4 rounded-2xl border border-[#D8E4DE] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-[#142B26]">
                  {approveTarget.status === 'APPROVED'
                    ? 'Mark refund as paid'
                    : 'Approve & process manual refund'}
                </h2>
                <p className="qc-tabular mt-0.5 text-xs text-[#3C5750]">
                  {approveTarget.orderNumber} · {formatPaymentMethodLabel(approveTarget.paymentMethod)}{' '}
                  · Request v{approveTarget.version}
                </p>
              </div>
              <button
                type="button"
                disabled={approvePending}
                onClick={() => setApproveTarget(null)}
                aria-label="Close modal"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#D8E4DE] text-[#3C5750] hover:text-[#142B26]"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>

            {approveError ? (
              <p
                role="alert"
                className="rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]"
              >
                {approveError}
              </p>
            ) : null}

            <div className="space-y-1">
              <label
                htmlFor="approve-amount"
                className="block text-xs font-semibold text-[#142B26]"
              >
                Approved refund amount ({approveTarget.currency})
              </label>
              <input
                id="approve-amount"
                type="number"
                step="0.01"
                min="0.01"
                required
                value={approveAmountMajor}
                onChange={(e) => setApproveAmountMajor(e.target.value)}
                className="qc-tabular min-h-[42px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
              />
              <p className="qc-tabular text-[11px] text-[#3C5750]">
                Max remaining refundable:{' '}
                {formatMinorMoney(
                  approveTarget.orderSnapshot?.remainingRefundableMinor ??
                    approveTarget.orderTotalMinor,
                  approveTarget.currency,
                )}
              </p>
            </div>

            {approveTarget.status === 'PENDING' ? (
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3 text-xs">
                <input
                  type="checkbox"
                  checked={markRefunded}
                  onChange={(e) => setMarkRefunded(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-[#D8E4DE] accent-[#075E46]"
                />
                <span>
                  <span className="block font-semibold text-[#142B26]">
                    Mark Refunded immediately &amp; record in Payment Ledger
                  </span>
                  <span className="mt-0.5 block text-[#3C5750]">
                    {approveTarget.paymentMethod === 'cod'
                      ? 'Records a manual COD payout reference in audit & payment tracking.'
                      : 'Attempts a Stripe test-mode refund when configured, or records your manual payout reference.'}
                  </span>
                </span>
              </label>
            ) : null}

            <div className="space-y-1">
              <label htmlFor="approve-ref" className="block text-xs font-semibold text-[#142B26]">
                Manual payout / refund reference (optional)
              </label>
              <input
                id="approve-ref"
                type="text"
                maxLength={160}
                value={paymentRefundRef}
                onChange={(e) => setPaymentRefundRef(e.target.value)}
                placeholder={
                  approveTarget.paymentMethod === 'cod'
                    ? 'e.g., UPI-REF-12345 or auto-generated COD-REF'
                    : 'e.g., re_... or bank transfer reference'
                }
                className="min-h-[42px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="approve-note" className="block text-xs font-semibold text-[#142B26]">
                Admin response note (optional)
              </label>
              <textarea
                id="approve-note"
                rows={3}
                maxLength={1000}
                value={approveAdminNote}
                onChange={(e) => setApproveAdminNote(e.target.value)}
                placeholder="Confirmation details visible to the customer..."
                className="w-full rounded-lg border border-[#D8E4DE] bg-white px-3 py-2 text-sm text-[#142B26]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={approvePending}
                onClick={() => setApproveTarget(null)}
                className="inline-flex min-h-[42px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-xs font-semibold text-[#142B26]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={approvePending}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
              >
                {approvePending ? (
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                ) : null}
                <span>
                  {approvePending
                    ? 'Processing...'
                    : markRefunded || approveTarget.status === 'APPROVED'
                      ? 'Confirm & Mark Refunded'
                      : 'Approve Only'}
                </span>
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Reject Modal */}
      {rejectTarget ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reject refund request"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <form
            onSubmit={(event) => void handleConfirmReject(event)}
            className="w-full max-w-lg space-y-4 rounded-2xl border border-[#D8E4DE] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-[#142B26]">Reject refund request</h2>
                <p className="qc-tabular mt-0.5 text-xs text-[#3C5750]">
                  {rejectTarget.orderNumber} · Request v{rejectTarget.version}
                </p>
              </div>
              <button
                type="button"
                disabled={rejectPending}
                onClick={() => setRejectTarget(null)}
                aria-label="Close modal"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#D8E4DE] text-[#3C5750] hover:text-[#142B26]"
              >
                <X aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>

            {rejectError ? (
              <p
                role="alert"
                className="rounded-lg border border-[#F3C5C1] bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]"
              >
                {rejectError}
              </p>
            ) : null}

            <div className="space-y-1">
              <label htmlFor="reject-note" className="block text-xs font-semibold text-[#142B26]">
                Rejection reason (required, min 5 characters)
              </label>
              <textarea
                id="reject-note"
                rows={4}
                required
                minLength={5}
                maxLength={1000}
                value={rejectAdminNote}
                onChange={(e) => setRejectAdminNote(e.target.value)}
                placeholder="Explain clearly why this refund request cannot be approved (shown to customer)..."
                className="w-full rounded-lg border border-[#D8E4DE] bg-white px-3 py-2 text-sm text-[#142B26]"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={rejectPending}
                onClick={() => setRejectTarget(null)}
                className="inline-flex min-h-[42px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-xs font-semibold text-[#142B26]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={rejectPending}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#B42318] px-4 text-xs font-semibold text-white hover:bg-[#912018] disabled:opacity-60"
              >
                {rejectPending ? (
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                ) : null}
                <span>{rejectPending ? 'Rejecting...' : 'Confirm rejection'}</span>
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Evidence Image Lightbox */}
      {previewImage ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={previewImage.label}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="relative max-h-[90vh] max-w-4xl overflow-hidden rounded-xl bg-white p-2 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setPreviewImage(null)}
              aria-label="Close image preview"
              className="absolute right-3 top-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-[#142B26] shadow hover:bg-[#EBF5F0]"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
            <img
              src={previewImage.url}
              alt={previewImage.label}
              className="max-h-[82vh] w-auto rounded-lg object-contain"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
