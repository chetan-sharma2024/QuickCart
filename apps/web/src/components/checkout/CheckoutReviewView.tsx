'use client';

import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Tag,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DISCOUNT_STACKING_RULE_SUMMARY,
  normalizeCouponCode,
  toOrderSubmitInputFromQuote,
  type AvailableCouponDto,
  type CheckoutInput,
  type CheckoutQuoteDto,
  type CreateOrderResultDto,
  type PublicStoreSettings,
  type UserSelf,
} from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { ApiRequestError, apiFetch } from '@/lib/client/api';
import {
  clearPendingOrderSubmission,
  ensureStableIdempotencyKeyForQuote,
  readCheckoutClientDraft,
  type CheckoutClientDraft,
} from '@/lib/client/checkout-draft';
import {
  formatDistanceLabel,
  formatMinorMoney,
  formatOrderTimestamp,
} from '@/lib/client/store-format';
import { addSafeClientMinor, multiplySafeClientMinor } from '@/store/cart-logic';
import { selectCartHydrated, selectCartItems, useAppDispatch, useAppSelector } from '@/store/hooks';
import { subtractPurchasedItems } from '@/store/cart-slice';

interface CheckoutReviewViewProps {
  profile: UserSelf | null;
  storeStatus:
    | { kind: 'configured'; settings: PublicStoreSettings }
    | { kind: 'unconfigured'; settings: null }
    | { kind: 'unavailable'; settings: null };
}

function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) {
    return '00:00';
  }
  const totalSec = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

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

export function CheckoutReviewView({ profile, storeStatus }: CheckoutReviewViewProps) {
  const router = useRouter();
  const dispatch = useAppDispatch();
  const cartHydrated = useAppSelector(selectCartHydrated);
  const cartItems = useAppSelector(selectCartItems);

  const [draft, setDraft] = useState<CheckoutClientDraft | null>(null);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [quote, setQuote] = useState<CheckoutQuoteDto | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<{
    code?: string;
    message: string;
    correlationId?: string;
  } | null>(null);
  const [acceptedQuote, setAcceptedQuote] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{
    code?: string;
    message: string;
    correlationId?: string;
  } | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const autoQuotedRef = useRef(false);

  // Coupon state
  const [availableCoupons, setAvailableCoupons] = useState<AvailableCouponDto[]>([]);
  const [couponInput, setCouponInput] = useState('');
  const [activeCouponCode, setActiveCouponCode] = useState<string>('');
  const [couponNotice, setCouponNotice] = useState<{
    kind: 'error' | 'success';
    text: string;
  } | null>(null);

  const emailVerified = Boolean(profile?.emailVerifiedAt);
  const phoneVerified = Boolean(profile?.phoneVerifiedAt && profile?.phone);
  const accountActive = profile?.status === 'Active';

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!profile?.id) {
      return;
    }
    let cancelled = false;
    apiFetch<AvailableCouponDto[]>('/api/coupons/available')
      .then((res) => {
        if (!cancelled && Array.isArray(res.data)) {
          setAvailableCoupons(res.data);
        }
      })
      .catch(() => {
        // non-blocking
      });
    return () => {
      cancelled = true;
    };
  }, [profile?.id]);

  useEffect(() => {
    if (!cartHydrated) {
      return;
    }
    let cancelled = false;
    const userId = profile?.id ?? null;

    queueMicrotask(() => {
      if (cancelled) {
        return;
      }
      const storedCoupon = readStoredCouponCode();
      setCouponInput(storedCoupon);
      setActiveCouponCode(storedCoupon);

      if (!userId) {
        setDraftLoaded(true);
        return;
      }
      const loaded = readCheckoutClientDraft(userId);
      setDraft(loaded);
      setDraftLoaded(true);

      if (
        loaded?.pendingSubmission &&
        Date.parse(loaded.pendingSubmission.quote.validUntil) > Date.now()
      ) {
        const pendingItemsKey = [...loaded.pendingSubmission.quote.items]
          .sort((a, b) => a.productId.localeCompare(b.productId))
          .map((i) => `${i.productId}:${i.quantity}`)
          .join('|');
        const currentItemsKey = [...cartItems]
          .sort((a, b) => a.productId.localeCompare(b.productId))
          .map((i) => `${i.productId}:${i.quantity}`)
          .join('|');
        const pendingCoupon = loaded.pendingSubmission.quote.pricing.couponCode ?? '';
        const addressMatches =
          JSON.stringify(loaded.deliveryAddress) ===
            JSON.stringify(loaded.pendingSubmission.quote.deliveryAddress) &&
          loaded.contactPhone === loaded.pendingSubmission.quote.contactPhone &&
          loaded.paymentMethod === loaded.pendingSubmission.quote.paymentMethod &&
          JSON.stringify(loaded.deliveryLocation?.coordinates ?? null) ===
            JSON.stringify(loaded.pendingSubmission.quote.deliveryLocation.coordinates) &&
          pendingCoupon === storedCoupon;

        if (pendingItemsKey === currentItemsKey && addressMatches) {
          setQuote(loaded.pendingSubmission.quote);
          autoQuotedRef.current = true;
        } else {
          clearPendingOrderSubmission(userId);
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [cartHydrated, cartItems, profile?.id]);

  const localSnapshotSubtotal = useMemo(() => {
    let sum = 0;
    let complete = cartItems.length > 0;
    for (const item of cartItems) {
      if (item.snapshot?.priceMinor !== undefined) {
        sum = addSafeClientMinor(
          sum,
          multiplySafeClientMinor(item.snapshot.priceMinor, item.quantity),
        );
      } else {
        complete = false;
      }
    }
    return complete ? sum : null;
  }, [cartItems]);

  const fetchServerQuote = useCallback(
    async (overrideCouponCode?: string | null) => {
      if (!profile?.id || !draft?.deliveryLocation || cartItems.length === 0) {
        return;
      }
      setQuoteLoading(true);
      setQuoteError(null);
      setSubmitError(null);
      setAcceptedQuote(false);

      const resolvedCoupon =
        overrideCouponCode === null
          ? ''
          : overrideCouponCode !== undefined
            ? normalizeCouponCode(overrideCouponCode)
            : activeCouponCode;

      const payload: CheckoutInput = {
        items: cartItems.map((item) => ({
          productId: item.productId,
          quantity: item.quantity,
        })),
        deliveryAddress: draft.deliveryAddress,
        deliveryLocation: draft.deliveryLocation,
        contactPhone: draft.contactPhone,
        paymentMethod: draft.paymentMethod,
        ...(resolvedCoupon ? { couponCode: resolvedCoupon } : {}),
      };

      try {
        const response = await apiFetch<CheckoutQuoteDto>('/api/checkout/quote', {
          method: 'POST',
          body: payload,
        });
        setQuote(response.data);
        if (resolvedCoupon && response.data.pricing.couponCode) {
          setActiveCouponCode(response.data.pricing.couponCode);
          setCouponInput(response.data.pricing.couponCode);
          writeStoredCouponCode(response.data.pricing.couponCode);
          if (overrideCouponCode !== undefined) {
            setCouponNotice({
              kind: 'success',
              text: `Coupon ${response.data.pricing.couponCode} applied.`,
            });
          }
        } else if (overrideCouponCode === null) {
          setActiveCouponCode('');
          setCouponInput('');
          writeStoredCouponCode(null);
          setCouponNotice(null);
        }
        // Bind stable Idempotency-Key immediately upon receiving the fresh quote
        ensureStableIdempotencyKeyForQuote(profile.id, response.data);
      } catch (error: unknown) {
        if (error instanceof ApiRequestError) {
          const isCouponError = error.code.startsWith('COUPON_');
          if (isCouponError && resolvedCoupon) {
            setCouponNotice({ kind: 'error', text: error.message });
            // Clear invalid stored coupon and re-quote cleanly without it
            setActiveCouponCode('');
            writeStoredCouponCode(null);
            if (overrideCouponCode === undefined) {
              try {
                const fallbackResponse = await apiFetch<CheckoutQuoteDto>('/api/checkout/quote', {
                  method: 'POST',
                  body: {
                    items: payload.items,
                    deliveryAddress: payload.deliveryAddress,
                    deliveryLocation: payload.deliveryLocation,
                    contactPhone: payload.contactPhone,
                    paymentMethod: payload.paymentMethod,
                  },
                });
                setQuote(fallbackResponse.data);
                ensureStableIdempotencyKeyForQuote(profile.id, fallbackResponse.data);
                return;
              } catch {
                // fall through to show quote error
              }
            } else {
              return;
            }
          }
          setQuote(null);
          setQuoteError({
            code: error.code,
            message: error.message,
            correlationId: error.correlationId,
          });
        } else {
          setQuote(null);
          setQuoteError({
            message: 'Unable to calculate an authoritative checkout quote right now.',
          });
        }
      } finally {
        setQuoteLoading(false);
      }
    },
    [activeCouponCode, cartItems, draft, profile],
  );

  useEffect(() => {
    if (
      autoQuotedRef.current ||
      !draftLoaded ||
      !cartHydrated ||
      !accountActive ||
      !emailVerified ||
      !phoneVerified ||
      !draft?.deliveryLocation ||
      cartItems.length === 0
    ) {
      return;
    }
    autoQuotedRef.current = true;
    void fetchServerQuote();
  }, [
    accountActive,
    cartHydrated,
    cartItems.length,
    draft,
    draftLoaded,
    emailVerified,
    fetchServerQuote,
    phoneVerified,
  ]);

  const quoteValidUntilMs = quote ? Date.parse(quote.validUntil) : 0;
  const quoteRemainingMs = quote ? Math.max(0, quoteValidUntilMs - nowMs) : 0;
  const isQuoteExpired = Boolean(quote && quoteRemainingMs <= 0);

  const handlePlaceCodOrder = async (): Promise<void> => {
    if (submitting || !profile?.id || !quote) {
      return;
    }
    setSubmitError(null);

    if (!acceptedQuote) {
      setSubmitError({
        message:
          quote.paymentMethod === 'stripe'
            ? 'Confirm that you accept the quoted total and Stripe online payment terms first.'
            : 'Confirm that you accept the quoted total and Cash on Delivery terms first.',
      });
      return;
    }

    if (isQuoteExpired) {
      setSubmitError({
        code: 'QUOTE_EXPIRED',
        message: 'This quote has expired. Refresh your quote to continue.',
      });
      return;
    }

    setSubmitting(true);
    const pendingSubmission = ensureStableIdempotencyKeyForQuote(profile.id, quote);
    const submitPayload = toOrderSubmitInputFromQuote(quote);

    try {
      const response = await apiFetch<CreateOrderResultDto>('/api/orders', {
        method: 'POST',
        headers: {
          'Idempotency-Key': pendingSubmission.idempotencyKey,
        },
        body: submitPayload,
      });

      clearPendingOrderSubmission(profile.id);
      writeStoredCouponCode(null);
      dispatch(
        subtractPurchasedItems(
          quote.items.map((item) => ({
            productId: item.productId,
            quantity: item.quantity,
          })),
        ),
      );

      if (response.data.order.paymentMethod === 'stripe') {
        if (response.data.payment.checkoutUrl) {
          window.location.assign(response.data.payment.checkoutUrl);
          return;
        }
        router.replace(`/orders/${encodeURIComponent(response.data.order.id)}/payment`);
        return;
      }

      router.replace(`/orders/${encodeURIComponent(response.data.order.id)}?placed=1`);
    } catch (error: unknown) {
      if (error instanceof ApiRequestError) {
        setSubmitError({
          code: error.code,
          message: error.message,
          correlationId: error.correlationId,
        });
      } else {
        setSubmitError({
          message:
            'Network interruption while placing your order. Retry safely — your Idempotency-Key prevents duplicate orders.',
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (!draftLoaded || !cartHydrated) {
    return (
      <div className="rounded-xl border border-[#D8E4DE] bg-white p-6 text-sm text-[#3C5750]">
        Loading your checkout details and cart...
      </div>
    );
  }

  if (!accountActive || !emailVerified || !phoneVerified) {
    return (
      <div className="space-y-4 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] p-6 text-sm text-[#7C4100]">
        <div className="flex items-start gap-3">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#8A4A00]" />
          <div className="space-y-2">
            <h1 className="text-lg font-semibold text-[#7C4100]">
              Account verification required for checkout quote
            </h1>
            <p className="text-xs">
              Verify both your email address and E.164 phone number before requesting an order
              quote.
            </p>
            <div className="flex flex-wrap gap-3 pt-1">
              {!emailVerified ? (
                <Link
                  href="/verify-email"
                  className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white"
                >
                  Verify email
                </Link>
              ) : null}
              {!phoneVerified ? (
                <Link
                  href="/account/verify-phone"
                  className="inline-flex min-h-[44px] items-center rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46]"
                >
                  Verify phone
                </Link>
              ) : null}
              <Link
                href="/checkout"
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
              >
                Back to checkout details
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (cartItems.length === 0 || !draft?.deliveryLocation) {
    return (
      <div className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-6">
        <div className="flex items-start gap-3">
          <ShoppingBag aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#075E46]" />
          <div className="space-y-2">
            <h1 className="text-lg font-semibold text-[#142B26]">
              {cartItems.length === 0
                ? 'Your cart is empty'
                : 'Complete your delivery address and pin first'}
            </h1>
            <p className="text-sm text-[#3C5750]">
              {cartItems.length === 0
                ? 'Add grocery items to your cart before requesting a checkout quote.'
                : 'Enter your structured delivery address and drop your delivery pin on Step 1 before locking a server quote.'}
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <Link
                href={cartItems.length === 0 ? '/products' : '/checkout'}
                className="inline-flex min-h-[44px] items-center rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936]"
              >
                {cartItems.length === 0 ? 'Browse groceries' : 'Return to delivery details'}
              </Link>
              <Link
                href="/cart"
                className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
              >
                View cart
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const subtotalDelta =
    quote && localSnapshotSubtotal !== null
      ? quote.pricing.subtotalMinor - localSnapshotSubtotal
      : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">Step 2 of 2 · Authoritative quote</p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
            {draft.paymentMethod === 'stripe'
              ? 'Review server quote & continue to Stripe'
              : 'Review server quote & confirm Cash on Delivery'}
          </h1>
          <p className="text-sm text-[#3C5750]">
            {draft.paymentMethod === 'stripe'
              ? 'Verify live item prices, delivery fee, and reservation window before opening Stripe hosted Checkout.'
              : 'Verify live item prices, delivery fee, and reservation terms before placing one idempotent COD order.'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link
            href="/checkout"
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
          >
            <ArrowLeft aria-hidden="true" className="h-4 w-4" />
            <span>Edit address</span>
          </Link>
          <button
            type="button"
            disabled={quoteLoading || submitting}
            onClick={() => void fetchServerQuote()}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
          >
            <RefreshCw
              aria-hidden="true"
              className={`h-4 w-4 ${quoteLoading ? 'animate-spin' : ''}`}
            />
            <span>{quoteLoading ? 'Refreshing...' : 'Refresh quote'}</span>
          </button>
        </div>
      </div>

      {quoteError ? (
        <div className="space-y-3 rounded-xl border border-[#F3C5C1] bg-white p-5">
          <FormErrorSummary
            title="Unable to issue checkout quote"
            message={quoteError.message}
            correlationId={quoteError.correlationId}
          />
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void fetchServerQuote()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
            >
              Try quote again
            </button>
            <Link
              href="/cart"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
            >
              Adjust items in cart
            </Link>
          </div>
        </div>
      ) : null}

      {quoteLoading && !quote ? (
        <div className="rounded-xl border border-[#D8E4DE] bg-white p-6 text-sm text-[#3C5750]">
          Calculating authoritative item prices, stock availability, and delivery fee on the
          server...
        </div>
      ) : null}

      {quote ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          {/* Left: Itemized quote + Address + Policy notices */}
          <div className="space-y-6">
            {isQuoteExpired ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] p-4 text-sm text-[#7C4100]"
              >
                <div className="flex items-start gap-2.5">
                  <Clock aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#8A4A00]" />
                  <div>
                    <p className="font-semibold">This checkout quote has expired</p>
                    <p className="text-xs">
                      Refresh your quote to verify current prices and stock without re-entering your
                      address.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void fetchServerQuote()}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#075E46] px-4 text-sm font-semibold text-white hover:bg-[#054936]"
                >
                  <RefreshCw aria-hidden="true" className="h-4 w-4" />
                  <span>Refresh quote</span>
                </button>
              </div>
            ) : null}

            {subtotalDelta !== 0 ? (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-xl border border-[#B2DDFF] bg-[#EFF8FF] p-4 text-sm text-[#175CD3]"
              >
                <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-semibold">Cart price updated on the server</p>
                  <p className="qc-tabular text-xs">
                    Cart snapshot subtotal was{' '}
                    {formatMinorMoney(localSnapshotSubtotal ?? 0, quote.pricing.currency)};
                    authoritative server subtotal is{' '}
                    {formatMinorMoney(quote.pricing.subtotalMinor, quote.pricing.currency)}.
                  </p>
                </div>
              </div>
            ) : null}

            <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D8E4DE] pb-3">
                <h2 className="text-base font-semibold text-[#142B26]">
                  Quoted items · {quote.items.length} line{quote.items.length === 1 ? '' : 's'}
                </h2>
                <span className="qc-tabular text-xs text-[#3C5750]">
                  Store: {quote.serviceability.storeName} · Settings v{quote.settingsVersion}
                </span>
              </div>

              <ul className="divide-y divide-[#D8E4DE]/70">
                {quote.items.map((line) => (
                  <li
                    key={line.productId}
                    className="flex items-center justify-between gap-4 py-3.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#142B26]">
                        <span className="truncate">{line.name}</span>
                        {line.discountBadge ? (
                          <span className="rounded bg-[#EBF5F0] px-1.5 py-0.5 text-[11px] font-bold text-[#075E46]">
                            {line.discountBadge}
                          </span>
                        ) : null}
                      </p>
                      <p className="qc-tabular text-xs text-[#3C5750]">
                        {line.sku} · {line.unit} · {line.quantity} ×{' '}
                        {formatMinorMoney(line.unitPriceMinor, line.currency)}
                        {line.originalUnitPriceMinor !== null &&
                        line.originalUnitPriceMinor !== undefined &&
                        line.originalUnitPriceMinor > line.unitPriceMinor ? (
                          <>
                            {' '}
                            <span className="text-[#667D77] line-through">
                              {formatMinorMoney(line.originalUnitPriceMinor, line.currency)}
                            </span>
                          </>
                        ) : null}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="qc-tabular text-sm font-semibold text-[#142B26]">
                        {formatMinorMoney(line.lineTotalMinor, line.currency)}
                      </p>
                      {line.originalLineTotalMinor !== null &&
                      line.originalLineTotalMinor !== undefined &&
                      line.originalLineTotalMinor > line.lineTotalMinor ? (
                        <p className="qc-tabular text-xs text-[#667D77] line-through">
                          {formatMinorMoney(line.originalLineTotalMinor, line.currency)}
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
              <h2 className="text-base font-semibold text-[#142B26]">Delivery snapshot</h2>
              <div className="mt-3 space-y-1 text-sm text-[#142B26]">
                <p>
                  {quote.deliveryAddress.line1}
                  {quote.deliveryAddress.line2 ? `, ${quote.deliveryAddress.line2}` : ''}
                </p>
                {quote.deliveryAddress.landmark ? (
                  <p className="text-xs text-[#3C5750]">
                    Landmark: {quote.deliveryAddress.landmark}
                  </p>
                ) : null}
                <p className="qc-tabular">
                  {quote.deliveryAddress.city}, {quote.deliveryAddress.state}{' '}
                  {quote.deliveryAddress.postalCode}
                </p>
                <p className="qc-tabular text-xs text-[#3C5750]">
                  Verified phone: {quote.contactPhone} · Distance:{' '}
                  {formatDistanceLabel(quote.serviceability.distanceMeters)} (within{' '}
                  {formatDistanceLabel(quote.serviceability.radiusMeters)})
                </p>
                {quote.deliveryAddress.deliveryInstructions ? (
                  <p className="pt-1 text-xs text-[#3C5750]">
                    Instructions: {quote.deliveryAddress.deliveryInstructions}
                  </p>
                ) : null}
              </div>
            </section>

            <section className="rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
              <h2 className="text-sm font-semibold text-[#142B26]">
                Order terms &amp; policy notes
              </h2>
              <ul className="mt-2 space-y-1.5 text-xs text-[#3C5750]">
                {quote.policyNotices.map((notice) => (
                  <li key={notice.code}>• {notice.message}</li>
                ))}
              </ul>
            </section>
          </div>

          {/* Right: Totals, timer, acceptance & idempotent submit */}
          <aside className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6 lg:sticky lg:top-6 lg:self-start">
            <div className="flex items-center justify-between border-b border-[#D8E4DE] pb-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#142B26]">
                <ShieldCheck aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                <span>Order total</span>
              </div>
              <span
                className={`qc-tabular text-xs font-semibold ${
                  isQuoteExpired ? 'text-[#B42318]' : 'text-[#075E46]'
                }`}
              >
                {isQuoteExpired ? 'Expired' : `Valid ${formatCountdown(quoteRemainingMs)}`}
              </span>
            </div>

            {/* Coupon code entry & available coupons picker */}
            <div className="space-y-2.5 border-b border-[#D8E4DE] pb-4">
              <label
                htmlFor="checkout-coupon-input"
                className="flex items-center gap-1.5 text-xs font-semibold text-[#142B26]"
              >
                <Tag aria-hidden="true" className="h-3.5 w-3.5 text-[#075E46]" />
                <span>Coupon code</span>
              </label>

              {quote.pricing.couponCode ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#B7E4C7] bg-[#ECFDF3] px-3 py-2 text-xs text-[#0E4E31]">
                  <div className="min-w-0">
                    <p className="font-semibold">{quote.pricing.couponCode} applied</p>
                    <p className="qc-tabular text-[11px]">
                      Discount -
                      {formatMinorMoney(
                        quote.pricing.couponDiscountMinor ?? 0,
                        quote.pricing.currency,
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={quoteLoading || submitting}
                    onClick={() => void fetchServerQuote(null)}
                    className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-md border border-[#16794B] bg-white px-2.5 text-xs font-semibold text-[#0E4E31] hover:bg-[#F7FAF8] disabled:opacity-50"
                  >
                    <X aria-hidden="true" className="h-3.5 w-3.5" />
                    <span>Remove</span>
                  </button>
                </div>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const code = normalizeCouponCode(couponInput);
                    if (!code) {
                      setCouponNotice({ kind: 'error', text: 'Enter a coupon code to apply.' });
                      return;
                    }
                    void fetchServerQuote(code);
                  }}
                  className="flex gap-2"
                >
                  <input
                    id="checkout-coupon-input"
                    type="text"
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                    placeholder="Enter code"
                    maxLength={32}
                    disabled={quoteLoading || submitting}
                    className="min-h-[40px] min-w-0 flex-1 rounded-lg border border-[#D8E4DE] bg-white px-3 text-xs font-semibold uppercase tracking-wide text-[#142B26] placeholder:font-normal placeholder:normal-case placeholder:tracking-normal placeholder:text-[#667D77] focus:border-[#075E46]"
                  />
                  <button
                    type="submit"
                    disabled={quoteLoading || submitting || !couponInput.trim()}
                    className="inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-lg border border-[#075E46] bg-white px-3.5 text-xs font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {quoteLoading ? 'Applying...' : 'Apply'}
                  </button>
                </form>
              )}

              {couponNotice ? (
                <p
                  role={couponNotice.kind === 'error' ? 'alert' : 'status'}
                  className={`text-xs ${
                    couponNotice.kind === 'error' ? 'text-[#B42318]' : 'text-[#0E4E31]'
                  }`}
                >
                  {couponNotice.text}
                </p>
              ) : null}

              {availableCoupons.length > 0 && !quote.pricing.couponCode ? (
                <div className="space-y-1.5 pt-1">
                  <p className="text-[11px] font-semibold text-[#3C5750]">Available coupons</p>
                  <ul className="space-y-1.5">
                    {availableCoupons.slice(0, 4).map((coupon) => (
                      <li
                        key={coupon.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-2.5 py-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-[#142B26]">
                            {coupon.code}{' '}
                            <span className="font-normal text-[#075E46]">({coupon.badgeText})</span>
                          </p>
                          <p className="qc-tabular truncate text-[11px] text-[#3C5750]">
                            {coupon.minCartSubtotalMinor
                              ? `Min ${formatMinorMoney(coupon.minCartSubtotalMinor, quote.pricing.currency)}`
                              : 'No min order'}
                            {coupon.scope === 'SPECIFIC_USERS' ? ' · Personal' : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={quoteLoading || submitting}
                          onClick={() => void fetchServerQuote(coupon.code)}
                          className="shrink-0 rounded border border-[#075E46] bg-white px-2 py-1 text-[11px] font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-50"
                        >
                          Apply
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>

            <dl className="space-y-2.5 text-sm">
              {(quote.pricing.totalDiscountMinor ?? 0) > 0 ? (
                <>
                  <div className="flex items-center justify-between">
                    <dt className="text-[#3C5750]">Original MRP subtotal</dt>
                    <dd className="qc-tabular font-medium text-[#142B26]">
                      {formatMinorMoney(
                        quote.pricing.originalSubtotalMinor ?? quote.pricing.subtotalMinor,
                        quote.pricing.currency,
                      )}
                    </dd>
                  </div>
                  {(quote.pricing.productDiscountMinor ?? 0) > 0 ? (
                    <div className="flex items-center justify-between text-[#0E4E31]">
                      <dt>Product offers</dt>
                      <dd className="qc-tabular font-medium">
                        -
                        {formatMinorMoney(
                          quote.pricing.productDiscountMinor ?? 0,
                          quote.pricing.currency,
                        )}
                      </dd>
                    </div>
                  ) : null}
                  {(quote.pricing.globalDiscountMinor ?? 0) > 0 ? (
                    <div className="flex items-center justify-between text-[#0E4E31]">
                      <dt>
                        Campaign
                        {quote.pricing.globalOfferName ? ` (${quote.pricing.globalOfferName})` : ''}
                      </dt>
                      <dd className="qc-tabular font-medium">
                        -
                        {formatMinorMoney(
                          quote.pricing.globalDiscountMinor ?? 0,
                          quote.pricing.currency,
                        )}
                      </dd>
                    </div>
                  ) : null}
                  {(quote.pricing.couponDiscountMinor ?? 0) > 0 ? (
                    <div className="flex items-center justify-between text-[#0E4E31]">
                      <dt>
                        Coupon
                        {quote.pricing.couponCode ? ` (${quote.pricing.couponCode})` : ''}
                      </dt>
                      <dd className="qc-tabular font-medium">
                        -
                        {formatMinorMoney(
                          quote.pricing.couponDiscountMinor ?? 0,
                          quote.pricing.currency,
                        )}
                      </dd>
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between border-t border-dashed border-[#D8E4DE] pt-2">
                    <dt className="text-[#3C5750]">Net subtotal</dt>
                    <dd className="qc-tabular font-medium text-[#142B26]">
                      {formatMinorMoney(quote.pricing.subtotalMinor, quote.pricing.currency)}
                    </dd>
                  </div>
                </>
              ) : (
                <div className="flex items-center justify-between">
                  <dt className="text-[#3C5750]">Subtotal</dt>
                  <dd className="qc-tabular font-medium text-[#142B26]">
                    {formatMinorMoney(quote.pricing.subtotalMinor, quote.pricing.currency)}
                  </dd>
                </div>
              )}
              <div className="flex items-center justify-between">
                <dt className="text-[#3C5750]">
                  Delivery fee
                  {quote.pricing.qualifiesForFreeDelivery ? ' (Free threshold met)' : ''}
                </dt>
                <dd className="qc-tabular font-medium text-[#142B26]">
                  {formatMinorMoney(quote.pricing.deliveryFeeMinor, quote.pricing.currency)}
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-[#3C5750]">Tax</dt>
                <dd className="qc-tabular font-medium text-[#142B26]">
                  {formatMinorMoney(quote.pricing.taxMinor, quote.pricing.currency)}
                </dd>
              </div>
              <div className="flex items-center justify-between border-t border-[#D8E4DE] pt-3 text-base font-semibold text-[#142B26]">
                <dt>
                  {quote.paymentMethod === 'stripe'
                    ? 'Total due via Stripe'
                    : 'Cash due on delivery'}
                </dt>
                <dd className="qc-tabular">
                  {formatMinorMoney(quote.pricing.totalMinor, quote.pricing.currency)}
                </dd>
              </div>
            </dl>

            <p className="text-[11px] leading-4 text-[#3C5750]">
              {DISCOUNT_STACKING_RULE_SUMMARY}
            </p>

            <p className="qc-tabular text-xs text-[#3C5750]">
              Quote expires at {formatOrderTimestamp(quote.validUntil, quote.pricing.timeZone)} (
              {quote.pricing.timeZone}). Payment method:{' '}
              {quote.paymentMethod === 'stripe' ? 'Stripe Online Checkout' : 'Cash on Delivery'}.
            </p>

            {storeStatus.kind === 'configured' ? (
              <p className="text-xs text-[#3C5750]">
                {quote.paymentMethod === 'stripe'
                  ? `Reserves stock for ${quote.reservationMinutes} minutes while Stripe completes payment verification.`
                  : `Placing this order reserves stock for ${quote.reservationMinutes} minutes while awaiting store confirmation.`}
              </p>
            ) : null}

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] p-3 text-xs text-[#142B26]">
              <input
                type="checkbox"
                checked={acceptedQuote}
                disabled={isQuoteExpired || submitting}
                onChange={(e) => setAcceptedQuote(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#075E46]"
              />
              <span>
                I accept the quoted{' '}
                {quote.paymentMethod === 'stripe' ? 'Stripe Checkout' : 'Cash on Delivery'} total (
                <strong className="qc-tabular">
                  {formatMinorMoney(quote.pricing.totalMinor, quote.pricing.currency)}
                </strong>
                ) and delivery terms.
              </span>
            </label>

            {submitError ? (
              <div className="space-y-2">
                <FormErrorSummary
                  title="Order could not be placed"
                  message={submitError.message}
                  correlationId={submitError.correlationId}
                />
                {submitError.code === 'QUOTE_EXPIRED' || submitError.code === 'QUOTE_CHANGED' ? (
                  <button
                    type="button"
                    onClick={() => void fetchServerQuote()}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0]"
                  >
                    <RefreshCw aria-hidden="true" className="h-4 w-4" />
                    <span>Fetch updated quote</span>
                  </button>
                ) : submitError.code === 'STOCK_CONFLICT' ||
                  submitError.code === 'ITEM_UNAVAILABLE' ? (
                  <Link
                    href="/cart"
                    className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26]"
                  >
                    Update quantities in cart
                  </Link>
                ) : null}
              </div>
            ) : null}

            <button
              type="button"
              disabled={submitting || quoteLoading || isQuoteExpired || !acceptedQuote}
              onClick={() => void handlePlaceCodOrder()}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936] disabled:cursor-not-allowed disabled:opacity-55"
            >
              <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
              <span>
                {submitting
                  ? quote.paymentMethod === 'stripe'
                    ? 'Preparing Stripe Checkout...'
                    : 'Placing COD order...'
                  : quote.paymentMethod === 'stripe'
                    ? 'Reserve Stock & Pay with Stripe'
                    : 'Place Cash on Delivery Order'}
              </span>
            </button>
          </aside>
        </div>
      ) : null}
    </div>
  );
}
