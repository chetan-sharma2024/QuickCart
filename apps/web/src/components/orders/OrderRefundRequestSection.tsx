'use client';

import {
  CheckCircle2,
  Clock,
  ImageUp,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  REFUND_REQUEST_MAX_EVIDENCE_IMAGES,
  REFUND_REQUEST_REASON_LABELS,
  REFUND_REQUEST_REASONS,
  REFUND_REQUEST_STATUS_LABELS,
  type CustomerOrderRefundContextDto,
  type ErrorEnvelope,
  type MediaUploadResponse,
  type OrderDetailDto,
  type RefundRequestDto,
  type RefundRequestReason,
  type RefundRequestStatus,
  type SuccessEnvelope,
} from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import { formatMinorMoney, formatOrderTimestamp } from '@/lib/client/store-format';

interface OrderRefundRequestSectionProps {
  order: OrderDetailDto;
}

const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_CLIENT_UPLOAD_BYTES = 5 * 1024 * 1024;

interface UploadedEvidenceItem {
  uploadRef: string;
  previewUrl: string;
  fileName: string;
}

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

export function OrderRefundRequestSection({ order }: OrderRefundRequestSectionProps) {
  const fileInputId = useId();
  const noteInputId = useId();
  const reasonSelectId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [context, setContext] = useState<CustomerOrderRefundContextDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [isFullOrder, setIsFullOrder] = useState(true);
  const [selectedQtyByProductId, setSelectedQtyByProductId] = useState<Record<string, number>>({});
  const [reason, setReason] = useState<RefundRequestReason>('DAMAGED_ITEM');
  const [note, setNote] = useState('');
  const [uploads, setUploads] = useState<UploadedEvidenceItem[]>([]);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{
    message: string;
    correlationId?: string;
  } | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);

  const [previewImage, setPreviewImage] = useState<{ url: string; label: string } | null>(null);

  const fetchContext = useCallback(async (signal?: AbortSignal): Promise<void> => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await apiFetch<CustomerOrderRefundContextDto>(
        `/api/orders/${encodeURIComponent(order.id)}/refund-request`,
        signal ? { signal } : {},
      );
      setContext(response.data);
    } catch (error: unknown) {
      if (signal?.aborted) {
        return;
      }
      if (error instanceof ApiRequestError) {
        setLoadError(error.message);
      } else {
        setLoadError('Unable to check refund eligibility right now.');
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [order.id]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchContext(controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [fetchContext, order.version, order.orderStatus]);

  const toggleItemSelection = (productId: string, maxQty: number): void => {
    setSelectedQtyByProductId((prev) => {
      const next = { ...prev };
      if (next[productId]) {
        delete next[productId];
      } else {
        next[productId] = Math.max(1, maxQty);
      }
      return next;
    });
  };

  const adjustItemQty = (productId: string, delta: number, maxQty: number): void => {
    setSelectedQtyByProductId((prev) => {
      const current = prev[productId] ?? 1;
      const updated = Math.min(maxQty, Math.max(1, current + delta));
      return { ...prev, [productId]: updated };
    });
  };

  const handleEvidenceFileChange = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (files.length === 0) {
      return;
    }

    setUploadError(null);
    const remainingSlots = REFUND_REQUEST_MAX_EVIDENCE_IMAGES - uploads.length;
    if (remainingSlots <= 0) {
      setUploadError(`You can attach up to ${REFUND_REQUEST_MAX_EVIDENCE_IMAGES} photos.`);
      return;
    }

    const batch = files.slice(0, remainingSlots);
    for (const file of batch) {
      if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
        setUploadError('Unsupported image format. Upload JPEG, PNG, or WebP files.');
        return;
      }
      if (file.size <= 0 || file.size > MAX_CLIENT_UPLOAD_BYTES) {
        setUploadError('Each photo must be between 1 byte and 5 MB.');
        return;
      }
    }

    setUploadingImage(true);
    try {
      const uploadedItems: UploadedEvidenceItem[] = [];
      for (const file of batch) {
        const formData = new FormData();
        formData.set('purpose', 'refund_evidence');
        formData.set('file', file);

        const response = await fetch('/api/media/upload', {
          method: 'POST',
          body: formData,
          credentials: 'same-origin',
          cache: 'no-store',
        });

        const payload = (await response.json().catch(() => null)) as
          | SuccessEnvelope<MediaUploadResponse>
          | ErrorEnvelope
          | null;

        if (!response.ok || !payload || !payload.success) {
          const message =
            payload && !payload.success
              ? payload.error.message
              : 'Could not upload evidence image. Please try again.';
          setUploadError(message);
          break;
        }

        uploadedItems.push({
          uploadRef: payload.data.uploadRef,
          previewUrl: payload.data.imageUrl ?? payload.data.previewUrl ?? '',
          fileName: file.name,
        });
      }

      if (uploadedItems.length > 0) {
        setUploads((prev) =>
          [...prev, ...uploadedItems].slice(0, REFUND_REQUEST_MAX_EVIDENCE_IMAGES),
        );
      }
    } catch {
      setUploadError('Network error while uploading photo evidence.');
    } finally {
      setUploadingImage(false);
    }
  };

  const removeUpload = (index: number): void => {
    setUploads((prev) => prev.filter((_, i) => i !== index));
    setUploadError(null);
  };

  const estimatePartialRefundMinor = (): number => {
    if (!context) {
      return 0;
    }
    if (isFullOrder) {
      return Math.min(order.pricing.totalMinor, context.eligibility.remainingRefundableMinor);
    }
    let rawItemsTotal = 0;
    let orderItemsSum = 0;
    for (const item of order.items) {
      orderItemsSum += item.lineTotalMinor;
      const qty = selectedQtyByProductId[item.productId];
      if (qty && qty > 0) {
        rawItemsTotal += item.unitPriceMinor * Math.min(qty, item.quantity);
      }
    }
    if (rawItemsTotal <= 0) {
      return 0;
    }
    let net = rawItemsTotal;
    if (orderItemsSum > 0 && order.pricing.subtotalMinor < orderItemsSum) {
      net = Math.floor((rawItemsTotal * order.pricing.subtotalMinor) / orderItemsSum);
    }
    return Math.min(
      Math.max(1, net),
      order.pricing.totalMinor,
      context.eligibility.remainingRefundableMinor,
    );
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting || uploadingImage) {
      return;
    }

    setSubmitError(null);
    setSubmitSuccess(null);

    const trimmedNote = note.trim();
    if (trimmedNote.length < 10) {
      setSubmitError({
        message: 'Please describe the issue in at least 10 characters.',
      });
      return;
    }

    const itemsPayload = isFullOrder
      ? []
      : Object.entries(selectedQtyByProductId)
          .filter(([, qty]) => qty > 0)
          .map(([productId, quantity]) => ({ productId, quantity }));

    if (!isFullOrder && itemsPayload.length === 0) {
      setSubmitError({
        message: 'Select at least one affected item or switch to Full order refund.',
      });
      return;
    }

    setSubmitting(true);
    try {
      await apiFetch<RefundRequestDto>(
        `/api/orders/${encodeURIComponent(order.id)}/refund-request`,
        {
          method: 'POST',
          body: {
            isFullOrder,
            items: itemsPayload,
            reason,
            note: trimmedNote,
            uploadRefs: uploads.map((u) => u.uploadRef),
          },
        },
      );
      setFormOpen(false);
      setNote('');
      setUploads([]);
      setSelectedQtyByProductId({});
      setSubmitSuccess(
        'Your refund request has been submitted for manual admin review. You will be notified once reviewed.',
      );
      await fetchContext();
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setSubmitError({
          message: error.message,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setSubmitError({
          message: 'Unable to submit refund request right now. Please try again.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const estimatedMinor = estimatePartialRefundMinor();
  const requests = context?.requests ?? [];
  const eligibility = context?.eligibility ?? null;

  return (
    <section
      aria-label="Refund requests"
      className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#D8E4DE] pb-3">
        <div className="flex items-center gap-2">
          <RotateCcw aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
          <h2 className="text-base font-semibold text-[#142B26]">Manual refund requests</h2>
        </div>

        {eligibility?.eligible && !formOpen ? (
          <button
            type="button"
            onClick={() => {
              setSubmitError(null);
              setSubmitSuccess(null);
              setFormOpen(true);
            }}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#075E46] px-4 text-xs font-semibold text-white hover:bg-[#054936]"
          >
            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Request refund</span>
          </button>
        ) : null}
      </div>

      {submitSuccess ? (
        <div
          role="status"
          className="mt-4 flex items-start gap-2.5 rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] p-3 text-xs text-[#0E4E31]"
        >
          <CheckCircle2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <p className="font-medium">{submitSuccess}</p>
        </div>
      ) : null}

      {loading && !context ? (
        <div className="flex items-center gap-2 py-4 text-xs text-[#3C5750]">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-[#075E46]" />
          <span>Checking refund eligibility...</span>
        </div>
      ) : loadError ? (
        <div className="mt-3">
          <FormErrorSummary title="Refund status unavailable" message={loadError} />
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {eligibility && eligibility.eligible && !formOpen ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#A6D8C5] bg-[#EBF5F0] px-3.5 py-2.5 text-xs text-[#142B26]">
              <span>
                Eligible for manual refund request (up to{' '}
                <strong className="qc-tabular">
                  {formatMinorMoney(eligibility.remainingRefundableMinor, eligibility.currency)}
                </strong>
                ).
                {eligibility.windowEndsAt ? (
                  <>
                    {' '}
                    Window ends{' '}
                    <span className="qc-tabular font-medium">
                      {formatOrderTimestamp(eligibility.windowEndsAt, order.timeZone)}
                    </span>
                    .
                  </>
                ) : null}
              </span>
            </div>
          ) : null}

          {eligibility && !eligibility.eligible && requests.length === 0 ? (
            <p className="text-xs text-[#3C5750]">
              {eligibility.reasonMessage ??
                `Manual refund requests can be submitted within ${eligibility.returnWindowDays} days of delivery.`}
            </p>
          ) : null}

          {eligibility && eligibility.alreadyRefundedMinor > 0 ? (
            <p className="qc-tabular text-xs text-[#3C5750]">
              Total refunded on this order:{' '}
              <span className="font-semibold text-[#142B26]">
                {formatMinorMoney(eligibility.alreadyRefundedMinor, eligibility.currency)}
              </span>{' '}
              · Remaining refundable:{' '}
              <span className="font-semibold text-[#142B26]">
                {formatMinorMoney(eligibility.remainingRefundableMinor, eligibility.currency)}
              </span>
            </p>
          ) : null}

          {formOpen && eligibility?.eligible ? (
            <form
              onSubmit={(event) => void handleSubmit(event)}
              className="space-y-4 rounded-xl border border-[#D8E4DE] bg-[#F7FAF8] p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#142B26]">Submit a refund request</h3>
                  <p className="mt-0.5 text-xs text-[#3C5750]">
                    Every request is reviewed manually by our store admin team. Final refund amounts
                    account for discounts, offers, and coupons applied at checkout.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  disabled={submitting}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#D8E4DE] bg-white text-[#3C5750] hover:text-[#142B26]"
                  aria-label="Close refund form"
                >
                  <X aria-hidden="true" className="h-4 w-4" />
                </button>
              </div>

              {submitError ? (
                <FormErrorSummary
                  title="Could not submit refund request"
                  message={submitError.message}
                  correlationId={submitError.correlationId}
                />
              ) : null}

              {/* Full order vs specific items */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#142B26]">Refund scope</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setIsFullOrder(true)}
                    className={`min-h-[38px] rounded-lg border px-3 text-xs font-semibold ${
                      isFullOrder
                        ? 'border-[#075E46] bg-[#075E46] text-white'
                        : 'border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#075E46]'
                    }`}
                  >
                    Full order
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsFullOrder(false)}
                    className={`min-h-[38px] rounded-lg border px-3 text-xs font-semibold ${
                      !isFullOrder
                        ? 'border-[#075E46] bg-[#075E46] text-white'
                        : 'border-[#D8E4DE] bg-white text-[#142B26] hover:border-[#075E46]'
                    }`}
                  >
                    Specific item(s)
                  </button>
                </div>

                {!isFullOrder ? (
                  <ul className="mt-2 divide-y divide-[#D8E4DE] rounded-lg border border-[#D8E4DE] bg-white">
                    {order.items.map((item) => {
                      const selectedQty = selectedQtyByProductId[item.productId] ?? 0;
                      const isSelected = selectedQty > 0;
                      return (
                        <li
                          key={item.productId}
                          className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 text-xs"
                        >
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleItemSelection(item.productId, item.quantity)}
                              className="h-4 w-4 rounded border-[#D8E4DE] text-[#075E46] accent-[#075E46]"
                            />
                            <span className="min-w-0">
                              <span className="block truncate font-semibold text-[#142B26]">
                                {item.name}
                              </span>
                              <span className="qc-tabular text-[#3C5750]">
                                Ordered {item.quantity} ×{' '}
                                {formatMinorMoney(item.unitPriceMinor, order.currency)}
                              </span>
                            </span>
                          </label>

                          {isSelected ? (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => adjustItemQty(item.productId, -1, item.quantity)}
                                disabled={selectedQty <= 1}
                                className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#D8E4DE] bg-white text-[#142B26] disabled:opacity-40"
                                aria-label={`Decrease quantity for ${item.name}`}
                              >
                                <Minus aria-hidden="true" className="h-3 w-3" />
                              </button>
                              <span className="qc-tabular w-6 text-center font-semibold text-[#142B26]">
                                {selectedQty}
                              </span>
                              <button
                                type="button"
                                onClick={() => adjustItemQty(item.productId, 1, item.quantity)}
                                disabled={selectedQty >= item.quantity}
                                className="inline-flex h-7 w-7 items-center justify-center rounded border border-[#D8E4DE] bg-white text-[#142B26] disabled:opacity-40"
                                aria-label={`Increase quantity for ${item.name}`}
                              >
                                <Plus aria-hidden="true" className="h-3 w-3" />
                              </button>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </div>

              {/* Reason selector */}
              <div className="space-y-1">
                <label htmlFor={reasonSelectId} className="block text-xs font-semibold text-[#142B26]">
                  Reason
                </label>
                <select
                  id={reasonSelectId}
                  value={reason}
                  onChange={(e) => setReason(e.target.value as RefundRequestReason)}
                  className="min-h-[42px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26]"
                >
                  {REFUND_REQUEST_REASONS.map((code) => (
                    <option key={code} value={code}>
                      {REFUND_REQUEST_REASON_LABELS[code]}
                    </option>
                  ))}
                </select>
              </div>

              {/* Note */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor={noteInputId} className="block text-xs font-semibold text-[#142B26]">
                    Describe the issue
                  </label>
                  <span className="qc-tabular text-[11px] text-[#3C5750]">
                    {note.trim().length}/1000 (min 10)
                  </span>
                </div>
                <textarea
                  id={noteInputId}
                  rows={3}
                  maxLength={1000}
                  required
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Share details such as damaged packaging, missing item, or wrong product received..."
                  className="w-full rounded-lg border border-[#D8E4DE] bg-white px-3 py-2 text-sm text-[#142B26] placeholder:text-[#667D77]"
                />
              </div>

              {/* Evidence photos */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={fileInputId} className="block text-xs font-semibold text-[#142B26]">
                    Photo evidence (optional, up to {REFUND_REQUEST_MAX_EVIDENCE_IMAGES})
                  </label>
                  <span className="qc-tabular text-[11px] text-[#3C5750]">
                    JPEG, PNG, or WebP · max 5 MB each
                  </span>
                </div>

                <input
                  ref={fileInputRef}
                  id={fileInputId}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  onChange={(event) => void handleEvidenceFileChange(event)}
                  disabled={
                    uploadingImage ||
                    submitting ||
                    uploads.length >= REFUND_REQUEST_MAX_EVIDENCE_IMAGES
                  }
                  className="sr-only"
                />

                {uploads.length > 0 ? (
                  <div className="grid grid-cols-3 gap-2 sm:max-w-sm">
                    {uploads.map((item, idx) => (
                      <div
                        key={item.uploadRef}
                        className="group relative overflow-hidden rounded-lg border border-[#D8E4DE] bg-white"
                      >
                        <img
                          src={item.previewUrl}
                          alt={`Evidence ${idx + 1}: ${item.fileName}`}
                          className="h-20 w-full object-cover"
                        />
                        <button
                          type="button"
                          onClick={() => removeUpload(idx)}
                          disabled={submitting}
                          className="absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-md bg-white/95 text-[#B42318] shadow-sm hover:bg-[#FEF3F2]"
                          aria-label={`Remove ${item.fileName}`}
                        >
                          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}

                {uploads.length < REFUND_REQUEST_MAX_EVIDENCE_IMAGES ? (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingImage || submitting}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-[#075E46] bg-white px-3.5 text-xs font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
                  >
                    {uploadingImage ? (
                      <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                    ) : (
                      <ImageUp aria-hidden="true" className="h-4 w-4" />
                    )}
                    <span>
                      {uploadingImage
                        ? 'Uploading photo...'
                        : uploads.length > 0
                          ? `Add another photo (${uploads.length}/${REFUND_REQUEST_MAX_EVIDENCE_IMAGES})`
                          : 'Attach photos'}
                    </span>
                  </button>
                ) : null}

                {uploadError ? (
                  <p role="alert" className="text-xs font-medium text-[#B42318]">
                    {uploadError}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#D8E4DE] pt-3">
                <div className="text-xs text-[#3C5750]">
                  Estimated refund cap:{' '}
                  <strong className="qc-tabular text-sm text-[#142B26]">
                    {estimatedMinor > 0
                      ? formatMinorMoney(estimatedMinor, order.currency)
                      : 'Select items'}
                  </strong>
                  <span className="block text-[11px] text-[#667D77]">
                    Exact amount is verified server-side against what you paid.
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setFormOpen(false)}
                    disabled={submitting}
                    className="inline-flex min-h-[42px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || uploadingImage || (!isFullOrder && estimatedMinor <= 0)}
                    className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-xs font-semibold text-white hover:bg-[#054936] disabled:opacity-60"
                  >
                    {submitting ? (
                      <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                    ) : null}
                    <span>{submitting ? 'Submitting...' : 'Submit request'}</span>
                  </button>
                </div>
              </div>
            </form>
          ) : null}

          {requests.length > 0 ? (
            <ul className="space-y-3">
              {requests.map((req) => (
                <li
                  key={req.id}
                  className="space-y-3 rounded-xl border border-[#D8E4DE] bg-[#F7FAF8] p-4 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${getStatusBadgeClasses(req.status)}`}
                        >
                          {REFUND_REQUEST_STATUS_LABELS[req.status]}
                        </span>
                        <span className="font-semibold text-[#142B26]">
                          {REFUND_REQUEST_REASON_LABELS[req.reason]}
                        </span>
                        <span className="text-[#3C5750]">
                          · {req.isFullOrder ? 'Full order' : `${req.items.length} item(s)`}
                        </span>
                      </div>
                      <p className="qc-tabular flex items-center gap-1 text-[11px] text-[#3C5750]">
                        <Clock aria-hidden="true" className="h-3 w-3" />
                        <span>
                          Submitted {formatOrderTimestamp(req.createdAt, order.timeZone)}
                        </span>
                      </p>
                    </div>

                    <div className="text-right">
                      <p className="qc-tabular text-sm font-semibold text-[#142B26]">
                        {formatMinorMoney(
                          req.approvedAmountMinor ?? req.requestedAmountMinor,
                          req.currency,
                        )}
                      </p>
                      <p className="text-[11px] text-[#3C5750]">
                        {req.approvedAmountMinor ? 'Approved amount' : 'Requested amount'}
                      </p>
                    </div>
                  </div>

                  {!req.isFullOrder && req.items.length > 0 ? (
                    <ul className="space-y-1 rounded-lg border border-[#D8E4DE] bg-white p-2.5 text-[11px] text-[#3C5750]">
                      {req.items.map((item) => (
                        <li
                          key={`${req.id}-${item.productId}`}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="truncate font-medium text-[#142B26]">
                            {item.quantity} × {item.title}
                          </span>
                          <span className="qc-tabular shrink-0">
                            {formatMinorMoney(item.lineTotalMinor, req.currency)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}

                  <p className="whitespace-pre-wrap text-xs text-[#142B26]">{req.note}</p>

                  {req.evidenceImages.length > 0 ? (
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
                            alt={`Refund evidence ${idx + 1}`}
                            className="h-16 w-16 object-cover"
                          />
                        </button>
                      ))}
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
                      <p className="font-semibold">Admin response</p>
                      <p className="mt-0.5 whitespace-pre-wrap">{req.adminNote}</p>
                    </div>
                  ) : null}

                  {req.status === 'REFUNDED' && req.paymentRefundRef ? (
                    <p className="qc-tabular text-[11px] text-[#3C5750]">
                      Refund reference:{' '}
                      <span className="font-mono font-medium text-[#142B26]">
                        {req.paymentRefundRef}
                      </span>
                      {req.refundedAt
                        ? ` · ${formatOrderTimestamp(req.refundedAt, order.timeZone)}`
                        : ''}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      {previewImage ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={previewImage.label}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="relative max-h-[90vh] max-w-3xl overflow-hidden rounded-xl bg-white p-2 shadow-xl"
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
    </section>
  );
}
