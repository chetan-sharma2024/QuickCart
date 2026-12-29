'use client';

import {
  AlertTriangle,
  ArrowRight,
  Clock,
  Layers,
  RefreshCw,
  ShoppingBag,
  Sparkles,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DISCOUNT_STACKING_RULE_SUMMARY,
  PROPOSED_CART_MAX_DISTINCT_LINES,
  normalizeCouponCode,
  type ActiveGlobalCampaignPublicDto,
  type AvailableCouponDto,
  type CartItemDisplaySnapshot,
  type PublicProductDto,
  type PublicStoreSettings,
  type ValidateCouponResultDto,
} from '@quickcart/contracts';
import { CartLineRow } from '@/components/cart/CartLineRow';
import { CartNoticeBanner } from '@/components/cart/CartNoticeBanner';
import { ConfirmActionDialog } from '@/components/identity/ConfirmActionDialog';
import { ApiRequestError, apiFetch, isAbortError } from '@/lib/client/api';
import { formatMinorMoney } from '@/lib/client/store-format';
import {
  computeCartPricingSummary,
  reconcileCartWithLiveCatalog,
  toCartDisplaySnapshot,
  type CartSettingsSnapshotState,
  type LiveProductLookupOutcome,
} from '@/store/cart-logic';
import {
  addItem,
  clearCart,
  decrementItem,
  refreshSnapshots,
  removeItem,
  reopenMergePrompt,
  setItemQuantity,
} from '@/store/cart-slice';
import {
  selectCartItems,
  selectCartMergePrompt,
  selectCartState,
  useAppDispatch,
  useAppSelector,
} from '@/store/hooks';

const COUPON_STORAGE_KEY = 'quickcart:coupon:v1';

function readStoredCouponCode(): string {
  try {
    const raw = window.sessionStorage.getItem(COUPON_STORAGE_KEY);
    return raw ? normalizeCouponCode(raw) : '';
  } catch {
    return '';
  }
}

function writeStoredCouponCode(code: string | null): void {
  try {
    if (code && code.trim()) {
      window.sessionStorage.setItem(COUPON_STORAGE_KEY, normalizeCouponCode(code));
    } else {
      window.sessionStorage.removeItem(COUPON_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

interface CartPageViewProps {
  isAuthenticated: boolean;
}

export function CartPageView({ isAuthenticated }: CartPageViewProps) {
  const dispatch = useAppDispatch();
  const cartState = useAppSelector(selectCartState);
  const items = useAppSelector(selectCartItems);
  const mergePrompt = useAppSelector(selectCartMergePrompt);

  const [clearDialogOpen, setClearDialogOpen] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [settingsState, setSettingsState] = useState<CartSettingsSnapshotState>({
    kind: 'loading',
  });
  const [lookupOutcomes, setLookupOutcomes] = useState<Record<string, LiveProductLookupOutcome>>(
    {},
  );
  const [hydratingLive, setHydratingLive] = useState(false);

  // Coupons & global offers state
  const [activeCampaign, setActiveCampaign] = useState<ActiveGlobalCampaignPublicDto | null>(null);
  const [availableCoupons, setAvailableCoupons] = useState<AvailableCouponDto[]>([]);
  const [couponInput, setCouponInput] = useState('');
  const [appliedCoupon, setAppliedCoupon] = useState<ValidateCouponResultDto | null>(null);
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponMessage, setCouponMessage] = useState<{
    kind: 'error' | 'success';
    text: string;
  } | null>(null);

  // Preserve original per-item cart prices across live snapshot updates during this /cart visit
  // so price changes remain visible cleanly until acknowledged or reloaded.
  const [baselinePriceMap, setBaselinePriceMap] = useState<Record<string, number>>({});
  const itemsRef = useRef(items);
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const restoredCouponRef = useRef(false);

  const productIdsKey = useMemo(
    () =>
      items
        .map((item) => item.productId)
        .sort()
        .join(','),
    [items],
  );

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    if (!cartState.hydrated) {
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    requestSeqRef.current += 1;
    const seq = requestSeqRef.current;

    const productIds = productIdsKey ? productIdsKey.split(',') : [];

    const runHydration = async (): Promise<void> => {
      if (productIds.length === 0) {
        setLookupOutcomes({});
        setHydratingLive(false);
        return;
      }

      setHydratingLive(true);

      const settingsPromise = apiFetch<PublicStoreSettings>('/api/settings/store', {
        signal: controller.signal,
      })
        .then((res): CartSettingsSnapshotState => ({
          kind: 'configured',
          settings: res.data,
        }))
        .catch((error: unknown): CartSettingsSnapshotState => {
          if (isAbortError(error)) {
            throw error;
          }
          if (error instanceof ApiRequestError && error.code === 'STORE_UNCONFIGURED') {
            return { kind: 'unconfigured', message: error.message };
          }
          if (error instanceof ApiRequestError) {
            return { kind: 'unavailable', message: error.message };
          }
          return {
            kind: 'unavailable',
            message: 'Unable to verify store delivery settings right now.',
          };
        });

      const productEntriesPromise = Promise.all(
        productIds.map(async (productId): Promise<[string, LiveProductLookupOutcome]> => {
          try {
            const res = await apiFetch<PublicProductDto>(
              `/api/products/${encodeURIComponent(productId)}`,
              { signal: controller.signal },
            );
            return [productId, { kind: 'ok', product: res.data }];
          } catch (error: unknown) {
            if (isAbortError(error)) {
              throw error;
            }
            if (
              error instanceof ApiRequestError &&
              (error.status === 404 || error.code === 'NOT_FOUND')
            ) {
              return [productId, { kind: 'not_found' }];
            }
            return [
              productId,
              {
                kind: 'error',
                message:
                  error instanceof ApiRequestError
                    ? error.message
                    : 'Connection error verifying item.',
              },
            ];
          }
        }),
      );

      try {
        const [nextSettingsState, entries] = await Promise.all([
          settingsPromise,
          productEntriesPromise,
        ]);
        if (seq !== requestSeqRef.current || controller.signal.aborted) {
          return;
        }

        setSettingsState(nextSettingsState);

        const nextOutcomeMap: Record<string, LiveProductLookupOutcome> = {};
        const snapshotUpdates: Record<string, CartItemDisplaySnapshot> = {};

        for (const [id, outcome] of entries) {
          nextOutcomeMap[id] = outcome;
          if (outcome.kind === 'ok') {
            snapshotUpdates[id] = toCartDisplaySnapshot(outcome.product);
          }
        }
        setLookupOutcomes(nextOutcomeMap);

        if (Object.keys(snapshotUpdates).length > 0) {
          const currentItems = itemsRef.current;
          setBaselinePriceMap((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const item of currentItems) {
              if (item.snapshot && next[item.productId] === undefined) {
                next[item.productId] = item.snapshot.priceMinor;
                changed = true;
              }
            }
            return changed ? next : prev;
          });
          dispatch(refreshSnapshots(snapshotUpdates));
        }
      } catch (error: unknown) {
        if (!isAbortError(error) && seq === requestSeqRef.current) {
          setSettingsState({
            kind: 'unavailable',
            message: 'Unable to load store delivery rules right now.',
          });
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setHydratingLive(false);
        }
      }
    };

    void runHydration();

    return () => {
      controller.abort();
    };
  }, [cartState.hydrated, productIdsKey, refreshToken, dispatch]);

  const itemsWithSessionBaseline = useMemo(
    () =>
      items.map((item) => {
        const baselinePrice = baselinePriceMap[item.productId];
        if (item.snapshot && baselinePrice !== undefined) {
          return {
            ...item,
            snapshot: {
              ...item.snapshot,
              priceMinor: baselinePrice,
            },
          };
        }
        return item;
      }),
    [items, baselinePriceMap],
  );

  const reconciledLines = useMemo(
    () =>
      reconcileCartWithLiveCatalog(
        itemsWithSessionBaseline,
        lookupOutcomes,
        settingsState.kind === 'configured' ? settingsState.settings.currency : 'INR',
      ),
    [itemsWithSessionBaseline, lookupOutcomes, settingsState],
  );

  const summary = useMemo(
    () => computeCartPricingSummary(reconciledLines, settingsState),
    [reconciledLines, settingsState],
  );

  // Load active global campaign and available coupons for signed-in users
  useEffect(() => {
    let cancelled = false;
    apiFetch<ActiveGlobalCampaignPublicDto | null>('/api/offers/active')
      .then((res) => {
        if (!cancelled) {
          setActiveCampaign(res.data ?? null);
        }
      })
      .catch(() => {
        // non-blocking
      });

    if (isAuthenticated) {
      apiFetch<AvailableCouponDto[]>('/api/coupons/available')
        .then((res) => {
          if (!cancelled && Array.isArray(res.data)) {
            setAvailableCoupons(res.data);
          }
        })
        .catch(() => {
          // non-blocking
        });
    }

    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, refreshToken]);

  const visibleAvailableCoupons = useMemo(
    () => (isAuthenticated ? availableCoupons : []),
    [isAuthenticated, availableCoupons],
  );

  const validateAndApplyCoupon = useCallback(
    async (rawCode: string, options?: { silentOnError?: boolean }): Promise<void> => {
      const normalized = normalizeCouponCode(rawCode);
      if (!normalized) {
        setCouponMessage({ kind: 'error', text: 'Enter a coupon code to apply.' });
        return;
      }
      if (!isAuthenticated) {
        writeStoredCouponCode(normalized);
        setCouponInput(normalized);
        setCouponMessage({
          kind: 'success',
          text: `Saved code ${normalized}. Sign in at checkout to verify and apply it.`,
        });
        return;
      }
      const activeItems = reconciledLines
        .filter((line) => line.status !== 'removed' && line.status !== 'out_of_stock')
        .map((line) => ({ productId: line.productId, quantity: line.quantity }));
      if (activeItems.length === 0) {
        return;
      }
      setCouponLoading(true);
      setCouponMessage(null);
      try {
        const res = await apiFetch<ValidateCouponResultDto>('/api/coupons/validate', {
          method: 'POST',
          body: { code: normalized, items: activeItems },
        });
        setAppliedCoupon(res.data);
        setCouponInput(res.data.coupon.code);
        writeStoredCouponCode(res.data.coupon.code);
        setCouponMessage({ kind: 'success', text: res.data.message });
      } catch (error: unknown) {
        setAppliedCoupon(null);
        writeStoredCouponCode(null);
        if (!options?.silentOnError) {
          setCouponMessage({
            kind: 'error',
            text:
              error instanceof ApiRequestError
                ? error.message
                : 'Unable to validate coupon code right now.',
          });
        }
      } finally {
        setCouponLoading(false);
      }
    },
    [isAuthenticated, reconciledLines],
  );

  // Restore stored coupon once cart lines finish hydrating
  const activeLinesFingerprint = useMemo(
    () =>
      reconciledLines
        .filter((line) => line.status !== 'removed' && line.status !== 'out_of_stock')
        .map((line) => `${line.productId}:${line.quantity}`)
        .sort()
        .join('|'),
    [reconciledLines],
  );

  useEffect(() => {
    if (!cartState.hydrated || hydratingLive || !activeLinesFingerprint) {
      return;
    }
    if (!restoredCouponRef.current) {
      restoredCouponRef.current = true;
      const stored = readStoredCouponCode();
      if (stored) {
        queueMicrotask(() => {
          setCouponInput(stored);
          if (isAuthenticated) {
            void validateAndApplyCoupon(stored, { silentOnError: false });
          }
        });
      }
      return;
    }
    // Re-validate currently applied coupon whenever active items/quantities change
    if (appliedCoupon && isAuthenticated) {
      const code = appliedCoupon.coupon.code;
      queueMicrotask(() => {
        void validateAndApplyCoupon(code, { silentOnError: false });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartState.hydrated, hydratingLive, activeLinesFingerprint, isAuthenticated]);

  const handleRemoveCoupon = (): void => {
    setAppliedCoupon(null);
    setCouponInput('');
    setCouponMessage(null);
    writeStoredCouponCode(null);
  };

  // Compute display totals incorporating product offers, global campaign preview, and validated coupon
  const productOfferSavingsMinor = useMemo(() => {
    let saved = 0;
    for (const line of reconciledLines) {
      if (line.status === 'removed' || line.status === 'out_of_stock') {
        continue;
      }
      if (
        line.originalUnitPriceMinor !== null &&
        line.originalUnitPriceMinor !== undefined &&
        line.effectiveUnitPriceMinor !== null &&
        line.originalUnitPriceMinor > line.effectiveUnitPriceMinor
      ) {
        saved += (line.originalUnitPriceMinor - line.effectiveUnitPriceMinor) * line.quantity;
      }
    }
    return saved;
  }, [reconciledLines]);

  const originalMrpSubtotalMinor = summary.subtotalMinor + productOfferSavingsMinor;

  const estimatedGlobalDiscountMinor = useMemo(() => {
    if (appliedCoupon) {
      return appliedCoupon.breakdown.globalDiscountMinor;
    }
    if (!activeCampaign || summary.subtotalMinor <= 1) {
      return 0;
    }
    let raw = 0;
    if (activeCampaign.discountType === 'PERCENTAGE') {
      raw = Math.floor((summary.subtotalMinor * activeCampaign.discountValue) / 100);
    } else {
      raw = activeCampaign.discountValue;
    }
    if (
      activeCampaign.maxDiscountAmountMinor !== null &&
      activeCampaign.maxDiscountAmountMinor !== undefined
    ) {
      raw = Math.min(raw, activeCampaign.maxDiscountAmountMinor);
    }
    return Math.max(0, Math.min(raw, summary.subtotalMinor - 1));
  }, [appliedCoupon, activeCampaign, summary.subtotalMinor]);

  const couponDiscountMinor = appliedCoupon?.breakdown.couponDiscountMinor ?? 0;
  const totalDiscountMinor =
    appliedCoupon?.breakdown.totalDiscountMinor ??
    productOfferSavingsMinor + estimatedGlobalDiscountMinor;
  const effectiveNetSubtotalMinor = appliedCoupon
    ? appliedCoupon.breakdown.finalSubtotalMinor
    : Math.max(0, summary.subtotalMinor - estimatedGlobalDiscountMinor);

  const effectiveDeliveryFeeMinor = useMemo(() => {
    if (settingsState.kind !== 'configured' || summary.deliveryFeeMinor === null) {
      return null;
    }
    if (effectiveNetSubtotalMinor === 0) {
      return 0;
    }
    return effectiveNetSubtotalMinor >= settingsState.settings.freeDeliveryThresholdMinor
      ? 0
      : settingsState.settings.deliveryFeeMinor;
  }, [settingsState, summary.deliveryFeeMinor, effectiveNetSubtotalMinor]);

  const effectiveEstimatedTotalMinor =
    effectiveDeliveryFeeMinor !== null
      ? effectiveNetSubtotalMinor + effectiveDeliveryFeeMinor + summary.taxMinor
      : null;

  const effectiveMeetsMinimum =
    settingsState.kind === 'configured'
      ? originalMrpSubtotalMinor >= settingsState.settings.minimumSubtotalMinor
      : summary.meetsMinimumSubtotal;

  const effectiveAmountToMinimum =
    settingsState.kind === 'configured'
      ? Math.max(0, settingsState.settings.minimumSubtotalMinor - originalMrpSubtotalMinor)
      : summary.amountToMinimumMinor;

  const effectiveAmountToFreeDelivery =
    settingsState.kind === 'configured' &&
    effectiveNetSubtotalMinor > 0 &&
    effectiveNetSubtotalMinor < settingsState.settings.freeDeliveryThresholdMinor
      ? Math.max(0, settingsState.settings.freeDeliveryThresholdMinor - effectiveNetSubtotalMinor)
      : 0;

  const handleRetrySync = (): void => {
    setRefreshToken((prev) => prev + 1);
  };

  if (!cartState.hydrated) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-semibold text-[#142B26]">Shopping cart</h1>
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-sm text-[#3C5750]"
        >
          Loading your saved grocery cart...
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <CartNoticeBanner />

      {mergePrompt && mergePrompt.dismissed && mergePrompt.plan.guestTotalUnits > 0 ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] px-4 py-3 text-sm text-[#0E4E31]"
        >
          <div className="flex items-start gap-2.5">
            <Layers aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#16794B]" />
            <span>
              You have <strong className="qc-tabular">{mergePrompt.plan.guestTotalUnits}</strong>{' '}
              guest cart unit{mergePrompt.plan.guestTotalUnits === 1 ? '' : 's'} kept separate on
              this browser.
            </span>
          </div>
          <button
            type="button"
            onClick={() => dispatch(reopenMergePrompt())}
            className="inline-flex min-h-[40px] items-center rounded-lg border border-[#16794B] bg-white px-3.5 text-xs font-semibold text-[#0E4E31] hover:bg-[#F7FAF8]"
          >
            Review guest cart merge
          </button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#142B26] sm:text-[28px] sm:leading-[36px]">
            Shopping cart
          </h1>
          <p className="qc-tabular text-sm text-[#3C5750]">
            {items.length} of {PROPOSED_CART_MAX_DISTINCT_LINES} item lines ·{' '}
            {summary.totalActiveUnits} active unit{summary.totalActiveUnits === 1 ? '' : 's'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRetrySync}
            disabled={hydratingLive}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#D8E4DE] bg-white px-3.5 text-sm font-semibold text-[#142B26] hover:border-[#075E46] disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 ${hydratingLive ? 'animate-spin' : ''}`}
            />
            <span>{hydratingLive ? 'Refreshing...' : 'Refresh prices'}</span>
          </button>

          {items.length > 0 ? (
            <button
              type="button"
              onClick={() => setClearDialogOpen(true)}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#F3C5C1] bg-white px-3.5 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
            >
              <Trash2 aria-hidden="true" className="h-4 w-4" />
              <span>Clear cart</span>
            </button>
          ) : null}
        </div>
      </div>

      {items.length === 0 ? (
        <section className="rounded-xl border border-[#D8E4DE] bg-white p-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-[#D8E4DE] bg-[#EBF5F0] text-[#075E46]">
            <ShoppingBag aria-hidden="true" className="h-6 w-6" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-[#142B26]">Your grocery cart is empty</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-[#3C5750]">
            Add fresh produce, dairy, staples, and household packs from our catalog. Your cart stays
            saved in this browser for your session.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/products"
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              <span>Browse groceries</span>
              <ArrowRight aria-hidden="true" className="h-4 w-4" />
            </Link>
            <Link
              href="/"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
            >
              Back to storefront
            </Link>
          </div>
        </section>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="space-y-4">
            {summary.priceChangedLineCount > 0 ? (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] px-4 py-3 text-sm text-[#7C4100]"
              >
                <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Live prices updated for {summary.priceChangedLineCount} item
                  {summary.priceChangedLineCount === 1 ? '' : 's'} in your cart. Totals below
                  reflect current catalog prices.
                </span>
              </div>
            ) : null}

            {summary.unavailableLineCount > 0 ? (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-[#F3C5C1] bg-[#FEF3F2] px-4 py-3 text-sm text-[#7A1B14]"
              >
                <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {summary.unavailableLineCount} item
                  {summary.unavailableLineCount === 1 ? ' is' : 's are'} currently out of stock or
                  no longer available for sale. Remove{' '}
                  {summary.unavailableLineCount === 1 ? 'it' : 'them'} to continue to checkout.
                </span>
              </div>
            ) : null}

            <ul aria-label="Cart grocery items" className="space-y-3">
              {reconciledLines.map((line) => (
                <CartLineRow
                  key={line.productId}
                  line={line}
                  onIncrement={(productId) =>
                    dispatch(
                      addItem({
                        productId,
                        delta: 1,
                        ...(line.liveProduct
                          ? { snapshot: toCartDisplaySnapshot(line.liveProduct) }
                          : {}),
                      }),
                    )
                  }
                  onDecrement={(productId) => dispatch(decrementItem({ productId }))}
                  onSetQuantity={(productId, quantity) =>
                    dispatch(
                      setItemQuantity({
                        productId,
                        quantity,
                        ...(line.liveProduct
                          ? { snapshot: toCartDisplaySnapshot(line.liveProduct) }
                          : {}),
                      }),
                    )
                  }
                  onRemove={(productId) => dispatch(removeItem({ productId }))}
                  onRetryLookup={handleRetrySync}
                />
              ))}
            </ul>
          </div>

          <aside aria-label="Cart order estimate" className="space-y-4">
            <div className="rounded-xl border border-[#D8E4DE] bg-white p-5">
              <h2 className="text-lg font-semibold text-[#142B26]">Order estimate</h2>

              {settingsState.kind === 'unconfigured' || settingsState.kind === 'unavailable' ? (
                <div
                  role="status"
                  className="mt-3 flex flex-col gap-2 rounded-lg border border-[#F6D3A8] bg-[#FEF6EE] px-3.5 py-2.5 text-xs text-[#7C4100]"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{settingsState.message}</span>
                  </div>
                  {settingsState.kind === 'unavailable' ? (
                    <div>
                      <button
                        type="button"
                        onClick={handleRetrySync}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-[#D8B48A] bg-white px-2.5 font-semibold text-[#7C4100]"
                      >
                        <RefreshCw aria-hidden="true" className="h-3 w-3" />
                        <span>Retry delivery rules</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {summary.isAcceptingOrders === false ? (
                <div
                  role="status"
                  className="mt-3 flex items-start gap-2 rounded-lg border border-[#F6D3A8] bg-[#FEF6EE] px-3.5 py-2.5 text-xs text-[#7C4100]"
                >
                  <Clock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    {summary.closedReason ?? 'Store ordering is currently paused or outside hours.'}{' '}
                    You can still review delivery pin eligibility on checkout.
                  </span>
                </div>
              ) : null}

              {activeCampaign ? (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] px-3 py-2 text-xs text-[#0E4E31]">
                  <Sparkles aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    <strong>{activeCampaign.name}</strong> ({activeCampaign.badgeText}) applies
                    automatically at checkout.
                  </span>
                </div>
              ) : null}

              {/* Coupon code input & available coupons */}
              <div className="mt-4 space-y-2.5 border-t border-[#D8E4DE] pt-4">
                <label
                  htmlFor="cart-coupon-input"
                  className="flex items-center gap-1.5 text-xs font-semibold text-[#142B26]"
                >
                  <Tag aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
                  <span>Have a coupon code?</span>
                </label>

                {appliedCoupon ? (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] px-3 py-2 text-xs text-[#0E4E31]">
                    <div className="min-w-0">
                      <p className="font-semibold">
                        {appliedCoupon.coupon.code} applied · {appliedCoupon.coupon.badgeText}
                      </p>
                      <p className="qc-tabular text-[11px]">
                        Saving{' '}
                        {formatMinorMoney(appliedCoupon.discountAmountMinor, summary.currency)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleRemoveCoupon}
                      className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-md border border-[#16794B] bg-white px-2.5 text-xs font-semibold text-[#0E4E31] hover:bg-[#F7FAF8]"
                    >
                      <X aria-hidden="true" className="h-3.5 w-3.5" />
                      <span>Remove</span>
                    </button>
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void validateAndApplyCoupon(couponInput);
                    }}
                    className="flex gap-2"
                  >
                    <input
                      id="cart-coupon-input"
                      type="text"
                      value={couponInput}
                      onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                      placeholder="e.g. WELCOME50"
                      maxLength={32}
                      disabled={couponLoading}
                      className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold uppercase tracking-wide text-[#142B26] placeholder:font-normal placeholder:normal-case placeholder:tracking-normal placeholder:text-[#667D77] focus:border-[#075E46]"
                    />
                    <button
                      type="submit"
                      disabled={couponLoading || !couponInput.trim()}
                      className="inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-lg border border-[#075E46] bg-white px-3.5 text-xs font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {couponLoading ? 'Checking...' : 'Apply'}
                    </button>
                  </form>
                )}

                {couponMessage ? (
                  <p
                    role={couponMessage.kind === 'error' ? 'alert' : 'status'}
                    className={`text-xs ${
                      couponMessage.kind === 'error' ? 'text-[#B42318]' : 'text-[#0E4E31]'
                    }`}
                  >
                    {couponMessage.text}
                  </p>
                ) : null}

                {isAuthenticated && visibleAvailableCoupons.length > 0 && !appliedCoupon ? (
                  <div className="space-y-1.5 pt-1">
                    <p className="text-[11px] font-semibold text-[#3C5750]">Available coupons</p>
                    <ul className="space-y-1.5">
                      {visibleAvailableCoupons.slice(0, 4).map((coupon) => (
                        <li
                          key={coupon.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 py-2"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-[#142B26]">
                              {coupon.code}{' '}
                              <span className="font-normal text-[#075E46]">
                                ({coupon.badgeText})
                              </span>
                            </p>
                            <p className="qc-tabular truncate text-[11px] text-[#3C5750]">
                              {coupon.minCartSubtotalMinor
                                ? `Min order ${formatMinorMoney(coupon.minCartSubtotalMinor, summary.currency)}`
                                : 'No min order'}
                              {coupon.scope === 'SPECIFIC_USERS' ? ' · Personal offer' : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={couponLoading}
                            onClick={() => void validateAndApplyCoupon(coupon.code)}
                            className="shrink-0 rounded border border-[#075E46] bg-white px-2 py-1 text-[11px] font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-50"
                          >
                            Apply
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : !isAuthenticated ? (
                  <p className="text-[11px] text-[#3C5750]">
                    <Link href="/login?returnTo=%2Fcart" className="font-semibold text-[#075E46] underline">
                      Sign in
                    </Link>{' '}
                    to view personal coupons and validate codes.
                  </p>
                ) : null}
              </div>

              <dl className="mt-4 space-y-2.5 border-t border-[#D8E4DE] pt-4 text-sm">
                <div className="flex items-center justify-between">
                  <dt className="text-[#3C5750]">
                    {totalDiscountMinor > 0 ? 'Original MRP subtotal' : 'Items subtotal'} (
                    {summary.totalActiveUnits} unit{summary.totalActiveUnits === 1 ? '' : 's'})
                  </dt>
                  <dd className="qc-tabular font-medium text-[#142B26]">
                    {formatMinorMoney(originalMrpSubtotalMinor, summary.currency)}
                  </dd>
                </div>

                {productOfferSavingsMinor > 0 ? (
                  <div className="flex items-center justify-between text-[#0E4E31]">
                    <dt>Product offers</dt>
                    <dd className="qc-tabular font-medium">
                      -{formatMinorMoney(productOfferSavingsMinor, summary.currency)}
                    </dd>
                  </div>
                ) : null}

                {estimatedGlobalDiscountMinor > 0 ? (
                  <div className="flex items-center justify-between text-[#0E4E31]">
                    <dt>
                      Campaign
                      {appliedCoupon?.breakdown.globalOfferName
                        ? ` (${appliedCoupon.breakdown.globalOfferName})`
                        : activeCampaign
                          ? ` (${activeCampaign.name})`
                          : ''}
                    </dt>
                    <dd className="qc-tabular font-medium">
                      -{formatMinorMoney(estimatedGlobalDiscountMinor, summary.currency)}
                    </dd>
                  </div>
                ) : null}

                {couponDiscountMinor > 0 && appliedCoupon ? (
                  <div className="flex items-center justify-between text-[#0E4E31]">
                    <dt>Coupon ({appliedCoupon.coupon.code})</dt>
                    <dd className="qc-tabular font-medium">
                      -{formatMinorMoney(couponDiscountMinor, summary.currency)}
                    </dd>
                  </div>
                ) : null}

                {totalDiscountMinor > 0 ? (
                  <div className="flex items-center justify-between border-t border-dashed border-[#D8E4DE] pt-2">
                    <dt className="text-[#3C5750]">Net subtotal</dt>
                    <dd className="qc-tabular font-medium text-[#142B26]">
                      {formatMinorMoney(effectiveNetSubtotalMinor, summary.currency)}
                    </dd>
                  </div>
                ) : null}

                <div className="flex items-center justify-between">
                  <dt className="text-[#3C5750]">
                    Estimated delivery fee
                    {effectiveDeliveryFeeMinor === 0 && effectiveNetSubtotalMinor > 0
                      ? ' (Free threshold met)'
                      : ''}
                  </dt>
                  <dd className="qc-tabular font-medium text-[#142B26]">
                    {settingsState.kind === 'loading'
                      ? 'Checking...'
                      : effectiveDeliveryFeeMinor !== null
                        ? effectiveDeliveryFeeMinor === 0
                          ? 'Free'
                          : formatMinorMoney(effectiveDeliveryFeeMinor, summary.currency)
                        : 'Unavailable'}
                  </dd>
                </div>

                <div className="flex items-center justify-between">
                  <dt className="text-[#3C5750]">Tax (none configured)</dt>
                  <dd className="qc-tabular font-medium text-[#142B26]">
                    {formatMinorMoney(summary.taxMinor, summary.currency)}
                  </dd>
                </div>

                <div className="flex items-center justify-between border-t border-[#D8E4DE] pt-3 text-base font-semibold text-[#142B26]">
                  <dt>Estimated total</dt>
                  <dd className="qc-tabular">
                    {effectiveEstimatedTotalMinor !== null
                      ? formatMinorMoney(effectiveEstimatedTotalMinor, summary.currency)
                      : 'Unavailable'}
                  </dd>
                </div>
              </dl>

              {effectiveMeetsMinimum === false && effectiveAmountToMinimum !== null ? (
                <p className="qc-tabular mt-3 rounded-lg border border-[#F6D3A8] bg-[#FEF6EE] px-3 py-2 text-xs text-[#7C4100]">
                  Add {formatMinorMoney(effectiveAmountToMinimum, summary.currency)} more to meet
                  the minimum order of{' '}
                  {formatMinorMoney(summary.minimumSubtotalMinor ?? 0, summary.currency)}.
                </p>
              ) : null}

              {effectiveAmountToFreeDelivery > 0 ? (
                <p className="qc-tabular mt-2 text-xs text-[#3C5750]">
                  Add {formatMinorMoney(effectiveAmountToFreeDelivery, summary.currency)} more to
                  qualify for free delivery.
                </p>
              ) : null}

              <p className="mt-3 text-[11px] leading-4 text-[#3C5750]">
                {DISCOUNT_STACKING_RULE_SUMMARY}
              </p>

              <p className="mt-2 text-xs leading-5 text-[#3C5750]">
                Estimates only. Final stock reservations, delivery distance check, and authoritative
                order totals run on the server at checkout.
              </p>

              <div className="mt-5 space-y-2.5">
                {summary.hasBlockingIssues ? (
                  <button
                    type="button"
                    disabled
                    className="inline-flex min-h-[44px] w-full cursor-not-allowed items-center justify-center rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-4 text-sm font-semibold text-[#667D77]"
                  >
                    Resolve unavailable items to continue
                  </button>
                ) : (
                  <Link
                    href={isAuthenticated ? '/checkout' : '/login?returnTo=%2Fcheckout'}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
                  >
                    <span>{isAuthenticated ? 'Continue to checkout' : 'Sign in to checkout'}</span>
                    <ArrowRight aria-hidden="true" className="h-4 w-4" />
                  </Link>
                )}

                <Link
                  href="/products"
                  className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
                >
                  Continue shopping
                </Link>
              </div>
            </div>
          </aside>
        </div>
      )}

      <ConfirmActionDialog
        open={clearDialogOpen}
        title="Clear shopping cart"
        entityLabel={`${items.length} line item${items.length === 1 ? '' : 's'} (${summary.totalActiveUnits} units)`}
        consequence="Remove all items saved in your current cart? Your other saved account/guest spaces will not be touched."
        confirmLabel="Clear cart"
        destructive
        onCancel={() => setClearDialogOpen(false)}
        onConfirm={() => {
          dispatch(clearCart());
          setClearDialogOpen(false);
        }}
      />
    </div>
  );
}
