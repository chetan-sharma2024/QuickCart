'use client';

import { AlertTriangle, Minus, Plus, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { PROPOSED_CART_MAX_UNITS_PER_LINE } from '@quickcart/contracts';
import { ProductMediaImage } from '@/components/catalog/ProductMediaImage';
import { formatMinorMoney } from '@/lib/client/store-format';
import { parseWholeUnitQuantityInput, type ReconciledCartLine } from '@/store/cart-logic';

interface CartLineRowProps {
  line: ReconciledCartLine;
  onIncrement: (productId: string) => void;
  onDecrement: (productId: string) => void;
  onSetQuantity: (productId: string, quantity: number) => void;
  onRemove: (productId: string) => void;
  onRetryLookup: () => void;
}

export function CartLineRow({
  line,
  onIncrement,
  onDecrement,
  onSetQuantity,
  onRemove,
  onRetryLookup,
}: CartLineRowProps) {
  const [editingValue, setEditingValue] = useState<string | null>(null);
  const [qtyError, setQtyError] = useState<string | null>(null);
  const displayedQty = editingValue ?? String(line.quantity);

  const commitDraftQuantity = (): void => {
    const rawValue = editingValue ?? String(line.quantity);
    const parsed = parseWholeUnitQuantityInput(rawValue);
    if (!parsed.ok) {
      setQtyError(parsed.message);
      return;
    }
    if (parsed.quantity === 0) {
      setQtyError('Use the remove button to delete an item.');
      setEditingValue(null);
      return;
    }
    setQtyError(null);
    setEditingValue(null);
    if (parsed.quantity !== line.quantity) {
      onSetQuantity(line.productId, parsed.quantity);
    }
  };

  const handleQtyFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    commitDraftQuantity();
  };

  const isUnavailable = line.status === 'removed' || line.status === 'out_of_stock';
  const atMaxUnits = line.quantity >= PROPOSED_CART_MAX_UNITS_PER_LINE;

  return (
    <li className="rounded-xl border border-[#D8E4DE] bg-white p-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <div className="w-20 shrink-0 sm:w-24">
          <Link href={`/products/${line.productId}`} className="block rounded-lg">
            <ProductMediaImage src={line.imageUrl} alt={line.name} />
          </Link>
        </div>

        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              {line.categoryName ? (
                <p className="text-xs font-medium text-[#3C5750]">{line.categoryName}</p>
              ) : null}
              <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-[#142B26]">
                <Link
                  href={`/products/${line.productId}`}
                  className="hover:text-[#075E46] hover:underline"
                >
                  {line.name}
                </Link>
                {line.discountBadge && !isUnavailable ? (
                  <span className="rounded bg-[#EBF5F0] px-1.5 py-0.5 text-[11px] font-bold text-[#075E46]">
                    {line.discountBadge}
                  </span>
                ) : null}
              </h2>
              <p className="qc-tabular text-xs text-[#3C5750]">
                Pack unit: {line.unit}
                {line.sku ? ` · SKU ${line.sku}` : ''}
                {line.effectiveUnitPriceMinor !== null ? (
                  <>
                    {' · '}
                    <span className="font-medium text-[#142B26]">
                      {formatMinorMoney(line.effectiveUnitPriceMinor, line.currency)}
                    </span>
                    {line.originalUnitPriceMinor !== null &&
                    line.originalUnitPriceMinor !== undefined &&
                    line.originalUnitPriceMinor > line.effectiveUnitPriceMinor ? (
                      <>
                        {' '}
                        <span className="text-[#667D77] line-through">
                          {formatMinorMoney(line.originalUnitPriceMinor, line.currency)}
                        </span>
                      </>
                    ) : null}
                    {` / ${line.unit}`}
                  </>
                ) : null}
              </p>
            </div>

            <div className="text-right">
              <p className="qc-tabular text-base font-semibold text-[#142B26]">
                {line.lineTotalMinor !== null && !isUnavailable
                  ? formatMinorMoney(line.lineTotalMinor, line.currency)
                  : isUnavailable
                    ? 'Excluded'
                    : 'Pending'}
              </p>
              {line.originalUnitPriceMinor !== null &&
              line.originalUnitPriceMinor !== undefined &&
              line.effectiveUnitPriceMinor !== null &&
              line.originalUnitPriceMinor > line.effectiveUnitPriceMinor &&
              !isUnavailable ? (
                <p className="qc-tabular text-xs text-[#667D77] line-through">
                  {formatMinorMoney(line.originalUnitPriceMinor * line.quantity, line.currency)}
                </p>
              ) : null}
              {line.status === 'price_changed' && line.snapshotPriceMinor !== null ? (
                <p className="qc-tabular text-xs text-[#8A4A00]">
                  Previously {formatMinorMoney(line.snapshotPriceMinor, line.currency)} /{' '}
                  {line.unit}
                </p>
              ) : null}
            </div>
          </div>

          {line.status === 'checking' ? (
            <p className="text-xs text-[#3C5750]">Verifying live price and availability...</p>
          ) : line.status !== 'ok' && line.statusMessage ? (
            <div
              role="status"
              className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                line.status === 'removed'
                  ? 'border-[#F3C5C1] bg-[#FEF3F2] text-[#7A1B14]'
                  : 'border-[#F6D3A8] bg-[#FEF6EE] text-[#7C4100]'
              }`}
            >
              <div className="flex items-center gap-1.5">
                <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                <span>{line.statusMessage}</span>
              </div>
              {line.status === 'lookup_failed' ? (
                <button
                  type="button"
                  onClick={onRetryLookup}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-[#D8B48A] bg-white px-2.5 font-semibold text-[#7C4100] hover:bg-[#FFF9F2]"
                >
                  <RefreshCw aria-hidden="true" className="h-3 w-3" />
                  <span>Retry</span>
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {!isUnavailable ? (
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label={`Quantity controls for ${line.name}`}
                  className="inline-flex min-h-[44px] items-center overflow-hidden rounded-lg border border-[#D8E4DE] bg-[#F7FAF8]"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setEditingValue(null);
                      setQtyError(null);
                      onDecrement(line.productId);
                    }}
                    aria-label={
                      line.quantity === 1
                        ? `Remove ${line.name} from cart`
                        : `Decrease quantity for ${line.name}`
                    }
                    className="inline-flex h-[42px] w-10 items-center justify-center text-[#142B26] hover:bg-[#EBF5F0] hover:text-[#075E46]"
                  >
                    <Minus aria-hidden="true" className="h-4 w-4" />
                  </button>

                  <form onSubmit={handleQtyFormSubmit} className="inline-flex items-center">
                    <label htmlFor={`qty-input-${line.productId}`} className="sr-only">
                      Quantity for {line.name}
                    </label>
                    <input
                      id={`qty-input-${line.productId}`}
                      type="text"
                      inputMode="numeric"
                      aria-label={`Quantity for ${line.name}`}
                      aria-invalid={qtyError ? true : undefined}
                      value={displayedQty}
                      onChange={(event) => {
                        setEditingValue(event.target.value);
                        if (qtyError) {
                          setQtyError(null);
                        }
                      }}
                      onBlur={commitDraftQuantity}
                      className="qc-tabular h-[42px] w-14 border-x border-[#D8E4DE] bg-white px-1.5 text-center text-sm font-semibold text-[#142B26] focus:border-[#075E46]"
                    />
                  </form>

                  <button
                    type="button"
                    onClick={() => {
                      setEditingValue(null);
                      setQtyError(null);
                      onIncrement(line.productId);
                    }}
                    disabled={atMaxUnits}
                    aria-label={`Increase quantity for ${line.name}`}
                    title={
                      atMaxUnits
                        ? `Maximum ${PROPOSED_CART_MAX_UNITS_PER_LINE} units per item`
                        : `Increase ${line.name}`
                    }
                    className="inline-flex h-[42px] w-10 items-center justify-center text-[#142B26] hover:bg-[#EBF5F0] hover:text-[#075E46] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Plus aria-hidden="true" className="h-4 w-4" />
                  </button>
                </div>

                {qtyError ? (
                  <p role="alert" className="text-xs font-medium text-[#B42318]">
                    {qtyError}
                  </p>
                ) : null}
              </div>
            ) : (
              <div />
            )}

            <button
              type="button"
              onClick={() => onRemove(line.productId)}
              aria-label={`Remove ${line.name}`}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#F3C5C1] bg-white px-3 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
            >
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Remove</span>
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}
