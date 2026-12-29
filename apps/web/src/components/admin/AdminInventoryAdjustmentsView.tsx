'use client';

import { ArrowLeft, CheckCircle2, History, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import type { AdminProductDto, InventoryAdjustmentResult } from '@quickcart/contracts';
import { ProductMediaImage } from '@/components/catalog/ProductMediaImage';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch, clearClientSensitiveState } from '@/lib/client/api';

interface AdminInventoryAdjustmentsViewProps {
  initialProducts: AdminProductDto[];
  initialSelectedProduct: AdminProductDto | null;
}

function createAdjustmentIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `qc-adj-${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  const randHex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `qc-adj-${Date.now()}-${randHex}`;
}

export function AdminInventoryAdjustmentsView({
  initialProducts,
  initialSelectedProduct,
}: AdminInventoryAdjustmentsViewProps) {
  const router = useRouter();
  const [products, setProducts] = useState<AdminProductDto[]>(initialProducts);
  const [selectedId, setSelectedId] = useState<string>(
    initialSelectedProduct?.id ?? initialProducts[0]?.id ?? '',
  );

  const [direction, setDirection] = useState<'add' | 'remove'>('add');
  const [quantityText, setQuantityText] = useState('1');
  const [reason, setReason] = useState('');

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [confirmedOutcome, setConfirmedOutcome] = useState<InventoryAdjustmentResult | null>(null);
  const [errorState, setErrorState] = useState<{
    message: string;
    code?: string;
    correlationId?: string;
  } | null>(null);

  const attemptRef = useRef<{ signature: string; key: string } | null>(null);

  const selectedProduct = useMemo(
    () => products.find((item) => item.id === selectedId) ?? null,
    [products, selectedId],
  );

  const parsedQty = useMemo(() => {
    const trimmed = quantityText.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }
    const val = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(val) || val < 1 || val > 1_000_000) {
      return null;
    }
    return val;
  }, [quantityText]);

  const signedDelta = parsedQty !== null ? (direction === 'add' ? parsedQty : -parsedQty) : null;
  const projectedOnHand =
    selectedProduct && signedDelta !== null ? selectedProduct.onHand + signedDelta : null;
  const projectedAvailable =
    selectedProduct && projectedOnHand !== null ? projectedOnHand - selectedProduct.reserved : null;
  const violatesReservedFloor =
    selectedProduct !== null &&
    projectedOnHand !== null &&
    projectedOnHand < selectedProduct.reserved;

  const refreshSelectedProduct = async (productId: string): Promise<void> => {
    setRefreshing(true);
    try {
      const res = await apiFetch<AdminProductDto>(`/api/admin/products/${productId}`);
      setProducts((prev) => {
        const exists = prev.some((item) => item.id === res.data.id);
        return exists
          ? prev.map((item) => (item.id === res.data.id ? res.data : item))
          : [res.data, ...prev];
      });
    } catch {
      // Ignore silent refresh error; form retains existing feedback
    } finally {
      setRefreshing(false);
    }
  };

  const handleOpenConfirm = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setErrorState(null);
    setConfirmedOutcome(null);

    if (!selectedProduct) {
      setErrorState({ message: 'Select a product to adjust stock.' });
      return;
    }
    if (parsedQty === null || signedDelta === null) {
      setErrorState({ message: 'Enter a positive whole integer quantity (at least 1).' });
      return;
    }
    if (violatesReservedFloor) {
      setErrorState({
        message: `Cannot remove ${parsedQty} units: projected on-hand (${projectedOnHand}) would drop below ${selectedProduct.reserved} reserved units.`,
      });
      return;
    }
    if (reason.trim().length < 3 || reason.trim().length > 300) {
      setErrorState({ message: 'Enter an audit reason between 3 and 300 characters.' });
      return;
    }

    setConfirmOpen(true);
  };

  const handleConfirmSubmit = async (): Promise<void> => {
    if (!selectedProduct || signedDelta === null || submitting) {
      return;
    }

    const payload = {
      productId: selectedProduct.id,
      quantityDelta: signedDelta,
      reason: reason.trim(),
      expectedVersion: selectedProduct.version,
    };

    const signature = JSON.stringify(payload);
    if (!attemptRef.current || attemptRef.current.signature !== signature) {
      attemptRef.current = {
        signature,
        key: createAdjustmentIdempotencyKey(),
      };
    }

    setSubmitting(true);
    setErrorState(null);

    try {
      const res = await apiFetch<InventoryAdjustmentResult>('/api/admin/inventory/adjustments', {
        method: 'POST',
        headers: {
          'Idempotency-Key': attemptRef.current.key,
        },
        body: payload,
      });

      attemptRef.current = null;
      setConfirmOpen(false);
      setConfirmedOutcome(res.data);
      setReason('');
      setQuantityText('1');
      setProducts((prev) =>
        prev.map((item) => (item.id === res.data.product.id ? res.data.product : item)),
      );
      router.refresh();
    } catch (error: unknown) {
      setConfirmOpen(false);
      if (error instanceof ApiRequestError) {
        if (error.status === 401) {
          clearClientSensitiveState();
          router.push('/login?reason=session_expired');
          return;
        }
        if (error.code === 'VERSION_CONFLICT') {
          await refreshSelectedProduct(selectedProduct.id);
        }
        setErrorState({
          message: error.message,
          code: error.code,
          ...(error.correlationId ? { correlationId: error.correlationId } : {}),
        });
      } else {
        setErrorState({ message: 'Unable to record stock adjustment right now.' });
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            href="/admin/inventory"
            className="inline-flex min-h-[36px] items-center gap-1.5 text-sm font-semibold text-[#075E46] hover:underline"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Back to inventory levels</span>
          </Link>
          <p className="text-xs font-medium text-[#3C5750]">Manual stock adjustment (M08)</p>
          <h1 className="text-2xl font-semibold text-[#142B26]">Adjust on-hand inventory</h1>
        </div>

        <Link
          href={
            selectedProduct
              ? `/admin/inventory/history?productId=${encodeURIComponent(selectedProduct.id)}`
              : '/admin/inventory/history'
          }
          className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
        >
          <History aria-hidden="true" className="h-4 w-4" />
          <span>View movement ledger</span>
        </Link>
      </div>

      {confirmedOutcome ? (
        <div
          role="status"
          className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] px-4 py-3.5 text-sm text-[#0E4E31]"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#16794B]" />
            <div className="space-y-0.5">
              <p className="font-semibold">
                Stock adjustment saved for {confirmedOutcome.product.name}
              </p>
              <p className="qc-tabular text-xs">
                Resulting counts — On-hand: <strong>{confirmedOutcome.product.onHand}</strong> ·
                Reserved: <strong>{confirmedOutcome.product.reserved}</strong> · Available:{' '}
                <strong>{confirmedOutcome.product.available}</strong> · Movement ID:{' '}
                <code className="font-mono">{confirmedOutcome.movementId}</code>
              </p>
            </div>
          </div>
          <Link
            href={`/admin/inventory/history?productId=${encodeURIComponent(confirmedOutcome.product.id)}`}
            className="inline-flex min-h-[36px] items-center rounded-lg border border-[#16794B] bg-white px-3 text-xs font-semibold text-[#0E4E31]"
          >
            Inspect ledger entry
          </Link>
        </div>
      ) : null}

      {errorState ? (
        <div className="space-y-2">
          <FormErrorSummary message={errorState.message} correlationId={errorState.correlationId} />
          {errorState.code === 'VERSION_CONFLICT' ? (
            <p className="text-xs text-[#3C5750]">
              Current stock figures were refreshed from the server while preserving your entered
              quantity and reason. Review the updated counts below and confirm to retry.
            </p>
          ) : null}
        </div>
      ) : null}

      {products.length === 0 ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <h2 className="text-base font-semibold text-[#142B26]">No grocery products found</h2>
          <p className="mt-1 text-sm text-[#3C5750]">
            Create a grocery SKU before recording manual inventory adjustments.
          </p>
          <div className="mt-4">
            <Link
              href="/admin/products/new"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white"
            >
              Add product
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <form
            onSubmit={handleOpenConfirm}
            noValidate
            className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6"
          >
            <div className="space-y-1.5">
              <label htmlFor="adj-product" className="block text-sm font-medium text-[#142B26]">
                Product <span className="text-xs text-[#B42318]">(Required)</span>
              </label>
              <select
                id="adj-product"
                value={selectedId}
                onChange={(event) => {
                  setSelectedId(event.target.value);
                  setErrorState(null);
                  setConfirmedOutcome(null);
                }}
                disabled={submitting}
                className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
              >
                {products.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.sku}) — On-hand: {item.onHand}, Avail: {item.available}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="adj-direction" className="block text-sm font-medium text-[#142B26]">
                  Adjustment direction
                </label>
                <select
                  id="adj-direction"
                  value={direction}
                  onChange={(event) => setDirection(event.target.value as 'add' | 'remove')}
                  disabled={submitting}
                  className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                >
                  <option value="add">Add stock (+)</option>
                  <option value="remove">Remove stock (-)</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="adj-qty" className="block text-sm font-medium text-[#142B26]">
                  Whole-unit quantity <span className="text-xs text-[#B42318]">(Required)</span>
                </label>
                <input
                  id="adj-qty"
                  type="number"
                  min={1}
                  max={1_000_000}
                  step={1}
                  value={quantityText}
                  onChange={(event) => setQuantityText(event.target.value)}
                  disabled={submitting}
                  className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="adj-reason" className="block text-sm font-medium text-[#142B26]">
                Audit reason <span className="text-xs text-[#B42318]">(Required, 3–300 chars)</span>
              </label>
              <textarea
                id="adj-reason"
                rows={3}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={300}
                disabled={submitting}
                placeholder="Morning supplier restock, spoiled crate write-off, cycle count correction..."
                className="w-full rounded-lg border border-[#D8E4DE] bg-white px-3 py-2 text-sm text-[#142B26] placeholder:text-[#667D77] focus:border-[#075E46]"
              />
            </div>

            {selectedProduct && projectedOnHand !== null && projectedAvailable !== null ? (
              <div
                className={`rounded-lg border p-3.5 text-xs ${
                  violatesReservedFloor
                    ? 'border-[#F3C5C1] bg-[#FEF3F2] text-[#7A1B14]'
                    : 'border-[#D8E4DE] bg-[#F7FAF8] text-[#142B26]'
                }`}
              >
                <p className="font-semibold">Projected balance after adjustment</p>
                <p className="qc-tabular mt-1">
                  On-hand: {selectedProduct.onHand} → <strong>{projectedOnHand}</strong> · Reserved:{' '}
                  <strong>{selectedProduct.reserved}</strong> · Available:{' '}
                  {selectedProduct.available} → <strong>{projectedAvailable}</strong>
                </p>
                {violatesReservedFloor ? (
                  <p className="mt-1 font-medium text-[#B42318]">
                    Invalid reduction: projected on-hand ({projectedOnHand}) cannot drop below
                    reserved ({selectedProduct.reserved}).
                  </p>
                ) : null}
              </div>
            ) : null}

            <button
              type="submit"
              disabled={submitting || !selectedProduct || violatesReservedFloor}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:cursor-not-allowed disabled:opacity-60"
            >
              Review &amp; confirm adjustment
            </button>
          </form>

          {selectedProduct ? (
            <aside className="h-fit space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5">
              <div className="flex items-start justify-between gap-2">
                <h2 className="text-base font-semibold text-[#142B26]">Selected SKU snapshot</h2>
                <button
                  type="button"
                  onClick={() => void refreshSelectedProduct(selectedProduct.id)}
                  disabled={refreshing}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded border border-[#D8E4DE] px-2.5 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
                >
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                  <span>{refreshing ? 'Refreshing' : 'Refresh'}</span>
                </button>
              </div>

              <div className="flex items-start gap-3">
                <div className="w-20 shrink-0">
                  <ProductMediaImage src={selectedProduct.imageUrl} alt={selectedProduct.name} />
                </div>
                <div className="min-w-0 space-y-1">
                  <p className="font-semibold text-[#142B26]">{selectedProduct.name}</p>
                  <p className="font-mono text-xs text-[#3C5750]">
                    SKU {selectedProduct.sku} · {selectedProduct.unit}
                  </p>
                  <p className="qc-tabular text-xs text-[#3C5750]">
                    Version {selectedProduct.version}
                  </p>
                </div>
              </div>

              <dl className="qc-tabular grid grid-cols-3 gap-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3 text-center">
                <div>
                  <dt className="text-[11px] font-medium text-[#3C5750]">On Hand</dt>
                  <dd className="text-lg font-semibold text-[#142B26]">{selectedProduct.onHand}</dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium text-[#3C5750]">Reserved</dt>
                  <dd className="text-lg font-semibold text-[#142B26]">
                    {selectedProduct.reserved}
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] font-medium text-[#3C5750]">Available</dt>
                  <dd className="text-lg font-semibold text-[#075E46]">
                    {selectedProduct.available}
                  </dd>
                </div>
              </dl>
            </aside>
          ) : null}
        </div>
      )}

      <ConfirmActionDialog
        open={confirmOpen}
        title="Confirm inventory adjustment?"
        entityLabel={selectedProduct ? `${selectedProduct.name} (${selectedProduct.sku})` : ''}
        consequence={
          selectedProduct && signedDelta !== null && projectedOnHand !== null
            ? `This writes an immutable Adjustment movement (${signedDelta > 0 ? `+${signedDelta}` : signedDelta} units), updating on-hand stock from ${selectedProduct.onHand} to ${projectedOnHand} (reserved stays ${selectedProduct.reserved}). Reason: "${reason.trim()}"`
            : ''
        }
        confirmLabel="Record adjustment"
        destructive={direction === 'remove'}
        pending={submitting}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void handleConfirmSubmit()}
      />
    </div>
  );
}
