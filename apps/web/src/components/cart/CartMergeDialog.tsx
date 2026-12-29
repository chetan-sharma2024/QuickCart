'use client';

import { AlertTriangle, Layers, ShoppingBag, Trash2, X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import {
  PROPOSED_CART_MAX_DISTINCT_LINES,
  PROPOSED_CART_MAX_UNITS_PER_LINE,
} from '@quickcart/contracts';
import { formatMinorMoney } from '@/lib/client/store-format';
import type { GuestMergePlan } from '@/store/cart-logic';

interface CartMergeDialogProps {
  open: boolean;
  plan: GuestMergePlan;
  onConfirmCombine: () => void;
  onConfirmReplaceWithGuest: () => void;
  onDismissKeepSeparate: () => void;
  onDiscardGuestCart: () => void;
}

export function CartMergeDialog({
  open,
  plan,
  onConfirmCombine,
  onConfirmReplaceWithGuest,
  onDismissKeepSeparate,
  onDiscardGuestCart,
}: CartMergeDialogProps) {
  if (!open) {
    return null;
  }

  return (
    <CartMergeDialogContent
      plan={plan}
      onConfirmCombine={onConfirmCombine}
      onConfirmReplaceWithGuest={onConfirmReplaceWithGuest}
      onDismissKeepSeparate={onDismissKeepSeparate}
      onDiscardGuestCart={onDiscardGuestCart}
    />
  );
}

function CartMergeDialogContent({
  plan,
  onConfirmCombine,
  onConfirmReplaceWithGuest,
  onDismissKeepSeparate,
  onDiscardGuestCart,
}: Omit<CartMergeDialogProps, 'open'>) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const frame = window.requestAnimationFrame(() => {
      const firstButton = dialogRef.current?.querySelector<HTMLElement>('button:not([disabled])');
      firstButton?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onDismissKeepSeparate();
        return;
      }
      if (event.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), a[href], input:not([disabled])',
          ),
        );
        if (focusables.length === 0) {
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!first || !last) {
          return;
        }
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('keydown', handleKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [onDismissKeepSeparate]);

  const hasSavedCustomerItems = plan.customerTotalUnits > 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-[#142B26]/55 backdrop-blur-xs"
        onClick={onDismissKeepSeparate}
      />

      <div
        ref={dialogRef}
        className="relative z-10 flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#D8E4DE] bg-white shadow-xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#D8E4DE] px-5 py-4 sm:px-6">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#D8E4DE] bg-[#EBF5F0] text-[#075E46]">
              <ShoppingBag aria-hidden="true" className="h-5 w-5" />
            </span>
            <div>
              <h2 id={titleId} className="text-lg font-semibold text-[#142B26]">
                Review guest cart merge
              </h2>
              <p id={descId} className="mt-0.5 text-sm text-[#3C5750]">
                {hasSavedCustomerItems
                  ? `Your browser has ${plan.guestTotalUnits} guest unit(s) and your account has ${plan.customerTotalUnits} saved unit(s). Choose how to combine them before checkout.`
                  : `Your browser has ${plan.guestTotalUnits} guest item unit(s). Confirm moving them into your signed-in account cart.`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onDismissKeepSeparate}
            aria-label="Keep guest cart separate and close review"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#D8E4DE] text-[#3C5750] hover:bg-[#F7FAF8] hover:text-[#142B26]"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
          {plan.duplicateCount > 0 || plan.hasConflicts ? (
            <div
              role="note"
              className="flex items-start gap-2.5 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] px-4 py-3 text-xs text-[#7C4100]"
            >
              <AlertTriangle
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-[#8A4A00]"
              />
              <div className="space-y-1">
                {plan.duplicateCount > 0 ? (
                  <p className="font-medium">
                    {plan.duplicateCount} matching item{plan.duplicateCount === 1 ? '' : 's'} will
                    combine quantities.
                  </p>
                ) : null}
                {plan.cappedUnitCount > 0 ? (
                  <p>
                    {plan.cappedUnitCount} line{plan.cappedUnitCount === 1 ? '' : 's'} exceed{' '}
                    {PROPOSED_CART_MAX_UNITS_PER_LINE} units when combined and will cap at{' '}
                    {PROPOSED_CART_MAX_UNITS_PER_LINE}.
                  </p>
                ) : null}
                {plan.droppedLineCount > 0 ? (
                  <p>
                    {plan.droppedLineCount} guest line{plan.droppedLineCount === 1 ? '' : 's'}{' '}
                    exceed the {PROPOSED_CART_MAX_DISTINCT_LINES}-item cart limit and cannot be
                    added automatically.
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="overflow-x-auto rounded-xl border border-[#D8E4DE]">
            <table className="min-w-full divide-y divide-[#D8E4DE] text-left text-sm">
              <thead className="bg-[#F7FAF8] text-xs font-semibold text-[#3C5750]">
                <tr>
                  <th scope="col" className="px-3.5 py-2.5">
                    Grocery item
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right">
                    Guest
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right">
                    Saved
                  </th>
                  <th scope="col" className="px-3.5 py-2.5 text-right">
                    Result
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#D8E4DE] bg-white">
                {plan.lines.map((line) => (
                  <tr
                    key={line.productId}
                    className={line.droppedForLineCap ? 'bg-[#FEF3F2]' : undefined}
                  >
                    <td className="px-3.5 py-2.5">
                      <p className="font-medium text-[#142B26]">{line.name}</p>
                      <p className="qc-tabular text-xs text-[#3C5750]">
                        {line.unit}
                        {line.priceMinor !== null
                          ? ` · ${formatMinorMoney(line.priceMinor, line.currency)}`
                          : ''}
                        {line.isDuplicate ? ' · Merged quantities' : ''}
                        {line.exceedsUnitCap
                          ? ` · Combined ${line.combinedUncappedQuantity} capped at ${PROPOSED_CART_MAX_UNITS_PER_LINE}`
                          : ''}
                        {line.droppedForLineCap
                          ? ` · Excluded (${PROPOSED_CART_MAX_DISTINCT_LINES}-line limit)`
                          : ''}
                      </p>
                    </td>
                    <td className="qc-tabular px-3 py-2.5 text-right text-[#3C5750]">
                      {line.guestQuantity}
                    </td>
                    <td className="qc-tabular px-3 py-2.5 text-right text-[#3C5750]">
                      {line.customerQuantity}
                    </td>
                    <td className="qc-tabular px-3.5 py-2.5 text-right font-semibold text-[#142B26]">
                      {line.droppedForLineCap ? '0 (Excluded)' : line.proposedQuantity}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex flex-col gap-2 border-t border-[#D8E4DE] bg-[#F7FAF8] px-5 py-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onDismissKeepSeparate}
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-xs font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              Keep separate for now
            </button>
            <button
              type="button"
              onClick={onDiscardGuestCart}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#F3C5C1] bg-white px-3.5 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
            >
              <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              <span>Discard guest items</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasSavedCustomerItems ? (
              <button
                type="button"
                onClick={onConfirmReplaceWithGuest}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#075E46] bg-white px-3.5 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
              >
                <Layers aria-hidden="true" className="h-4 w-4" />
                <span>Use guest cart ({plan.guestTotalUnits})</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={onConfirmCombine}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Confirm merge ({plan.mergedTotalUnits})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
