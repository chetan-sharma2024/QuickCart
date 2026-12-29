'use client';

import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  CreditCard,
  MapPin,
  ShieldCheck,
  ShoppingBag,
  XCircle,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  DeliveryAddressSchema,
  type DeliveryAddress,
  type DeliveryServiceabilityEvaluation,
  type GeoPoint,
  type PaymentMethod,
  type PublicStoreSettings,
  type UserSelf,
} from '@quickcart/contracts';
import { FormErrorSummary } from '@/components/identity/FormErrorSummary';
import { LeafletPinMap } from '@/components/maps/LeafletPinMap';
import { apiFetch } from '@/lib/client/api';
import { readCheckoutClientDraft, writeCheckoutClientDraft } from '@/lib/client/checkout-draft';
import {
  formatDistanceLabel,
  formatMinorMoney,
  minorToMajorInputString,
  parseMajorInputToMinor,
} from '@/lib/client/store-format';
import { evaluateCheckoutServiceabilityAction } from '@/lib/server/store-actions';
import {
  addSafeClientMinor,
  computeTotalCartUnits,
  multiplySafeClientMinor,
} from '@/store/cart-logic';
import { selectCartHydrated, selectCartItems, useAppSelector } from '@/store/hooks';

interface CheckoutServiceabilityViewProps {
  profile: UserSelf | null;
  storeStatus:
    | { kind: 'configured'; settings: PublicStoreSettings }
    | { kind: 'unconfigured'; settings: null }
    | { kind: 'unavailable'; settings: null };
  stripeProviderReady?: boolean;
}

interface AddressFormState {
  line1: string;
  line2: string;
  landmark: string;
  city: string;
  state: string;
  postalCode: string;
  deliveryInstructions: string;
}

const EMPTY_ADDRESS_FORM: AddressFormState = {
  line1: '',
  line2: '',
  landmark: '',
  city: '',
  state: '',
  postalCode: '',
  deliveryInstructions: '',
};

export function CheckoutServiceabilityView({
  profile,
  storeStatus,
  stripeProviderReady = false,
}: CheckoutServiceabilityViewProps) {
  const router = useRouter();
  const cartHydrated = useAppSelector(selectCartHydrated);
  const cartItems = useAppSelector(selectCartItems);

  const codEnabled =
    storeStatus.kind === 'configured' && storeStatus.settings.enabledPaymentMethods.includes('cod');
  const stripeEnabledInStore =
    storeStatus.kind === 'configured' &&
    storeStatus.settings.enabledPaymentMethods.includes('stripe');
  const stripeAvailable = stripeEnabledInStore && stripeProviderReady;

  const defaultPaymentMethod: PaymentMethod = codEnabled
    ? 'cod'
    : stripeAvailable
      ? 'stripe'
      : 'cod';

  const [deliveryPin, setDeliveryPin] = useState<GeoPoint | undefined>(undefined);
  const [addressForm, setAddressForm] = useState<AddressFormState>(EMPTY_ADDRESS_FORM);
  const [contactPhoneInput, setContactPhoneInput] = useState<string>(profile?.phone ?? '');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(defaultPaymentMethod);
  const [manualSubtotalMajor, setManualSubtotalMajor] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [evaluation, setEvaluation] = useState<DeliveryServiceabilityEvaluation | null>(null);
  const [profileVersion, setProfileVersion] = useState<number>(profile?.version ?? 0);
  const [errorState, setErrorState] = useState<{
    title?: string;
    message: string;
    correlationId?: string;
  } | null>(null);

  useEffect(() => {
    if (!profile?.id) {
      return;
    }
    let cancelled = false;
    const userId = profile.id;
    const verifiedPhone = profile.phone;
    queueMicrotask(() => {
      if (cancelled) {
        return;
      }
      const existingDraft = readCheckoutClientDraft(userId);
      const savedAddress = profile.defaultDeliveryAddress ?? null;
      const savedLocation = profile.defaultDeliveryLocation ?? null;
      if (existingDraft) {
        setAddressForm({
          line1: existingDraft.deliveryAddress.line1,
          line2: existingDraft.deliveryAddress.line2 ?? '',
          landmark: existingDraft.deliveryAddress.landmark ?? '',
          city: existingDraft.deliveryAddress.city,
          state: existingDraft.deliveryAddress.state,
          postalCode: existingDraft.deliveryAddress.postalCode,
          deliveryInstructions: existingDraft.deliveryAddress.deliveryInstructions ?? '',
        });
        if (existingDraft.deliveryLocation) {
          setDeliveryPin(existingDraft.deliveryLocation);
        } else if (savedLocation) {
          setDeliveryPin(savedLocation);
        }
        setContactPhoneInput(verifiedPhone ?? existingDraft.contactPhone);
        const canKeepSavedMethod =
          (existingDraft.paymentMethod === 'cod' && codEnabled) ||
          (existingDraft.paymentMethod === 'stripe' && stripeAvailable);
        setPaymentMethod(canKeepSavedMethod ? existingDraft.paymentMethod : defaultPaymentMethod);
      } else {
        if (savedAddress) {
          setAddressForm({
            line1: savedAddress.line1,
            line2: savedAddress.line2 ?? '',
            landmark: savedAddress.landmark ?? '',
            city: savedAddress.city,
            state: savedAddress.state,
            postalCode: savedAddress.postalCode,
            deliveryInstructions: savedAddress.deliveryInstructions ?? '',
          });
        }
        if (savedLocation) {
          setDeliveryPin(savedLocation);
        }
        if (verifiedPhone) {
          setContactPhoneInput(verifiedPhone);
        }
        setPaymentMethod(defaultPaymentMethod);
      }
      setProfileVersion(profile.version);
    });
    return () => {
      cancelled = true;
    };
  }, [
    codEnabled,
    defaultPaymentMethod,
    profile?.defaultDeliveryAddress,
    profile?.defaultDeliveryLocation,
    profile?.id,
    profile?.phone,
    profile?.version,
    stripeAvailable,
  ]);

  const emailVerified = Boolean(profile?.emailVerifiedAt);
  const phoneVerified = Boolean(profile?.phoneVerifiedAt && profile?.phone);
  const accountActive = profile?.status === 'Active';
  const activeCurrency = storeStatus.settings?.currency ?? 'INR';

  const cartStats = useMemo(() => {
    let subtotalMinor = 0;
    let missingPrice = false;
    for (const item of cartItems) {
      if (item.snapshot?.priceMinor !== undefined) {
        subtotalMinor = addSafeClientMinor(
          subtotalMinor,
          multiplySafeClientMinor(item.snapshot.priceMinor, item.quantity),
        );
      } else {
        missingPrice = true;
      }
    }
    return {
      totalUnits: computeTotalCartUnits(cartItems),
      subtotalMinor,
      missingPrice,
    };
  }, [cartItems]);

  const effectiveSubtotalMajor =
    manualSubtotalMajor ??
    (cartHydrated && cartItems.length > 0 && !cartStats.missingPrice
      ? minorToMajorInputString(cartStats.subtotalMinor)
      : '150.00');

  const handleCheckServiceability = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (checking) {
      return;
    }

    setErrorState(null);

    if (!deliveryPin) {
      setErrorState({
        title: 'Serviceability check could not complete',
        message:
          'Drop a delivery pin on the map or enter latitude and longitude coordinates first.',
      });
      return;
    }

    const parsedSubtotalMinor = parseMajorInputToMinor(effectiveSubtotalMajor);
    if (parsedSubtotalMinor === null) {
      setErrorState({
        title: 'Serviceability check could not complete',
        message: 'Enter a valid non-negative cart subtotal (max 2 decimal places).',
      });
      return;
    }

    setChecking(true);
    try {
      const result = await evaluateCheckoutServiceabilityAction({
        deliveryLocation: deliveryPin,
        subtotalMinor: parsedSubtotalMinor,
      });

      if (!result.ok) {
        setEvaluation(null);
        setErrorState({
          title: 'Serviceability check could not complete',
          message: result.message,
          correlationId: result.correlationId,
        });
        return;
      }

      setEvaluation(result.data);
    } catch {
      setEvaluation(null);
      setErrorState({
        title: 'Serviceability check could not complete',
        message: 'Unable to evaluate delivery serviceability right now. Please try again.',
      });
    } finally {
      setChecking(false);
    }
  };

  const handleContinueToReview = (): void => {
    setErrorState(null);

    if (!profile) {
      setErrorState({
        title: 'Sign in required',
        message: 'Your customer profile could not be loaded. Refresh or sign in again.',
      });
      return;
    }

    if (!accountActive || !emailVerified || !phoneVerified) {
      setErrorState({
        title: 'Verification required before checkout',
        message:
          'Verify both your email address and E.164 phone number before requesting a server order quote.',
      });
      return;
    }

    if (!cartHydrated || cartItems.length === 0) {
      setErrorState({
        title: 'Your cart is empty',
        message: 'Add at least one grocery item to your cart before reviewing a checkout quote.',
      });
      return;
    }

    if (storeStatus.kind !== 'configured' || !storeStatus.settings.isAcceptingOrders) {
      setErrorState({
        title: 'Store is not accepting orders right now',
        message:
          storeStatus.settings?.closedReason ??
          'Store ordering is paused or outside scheduled business hours.',
      });
      return;
    }

    if (paymentMethod === 'cod' && !codEnabled) {
      setErrorState({
        title: 'Cash on Delivery unavailable',
        message:
          'Cash on Delivery is currently disabled in Store Settings. Choose Stripe Online Checkout or check back later.',
      });
      return;
    }

    if (paymentMethod === 'stripe' && !stripeAvailable) {
      setErrorState({
        title: 'Stripe Online Checkout unavailable',
        message: stripeEnabledInStore
          ? 'Stripe test-mode credentials are not configured on the server yet.'
          : 'Stripe Online Checkout is disabled in Store Settings.',
      });
      return;
    }

    if (!deliveryPin) {
      setErrorState({
        title: 'Delivery location pin missing',
        message: 'Place your delivery pin on the map or enter latitude and longitude coordinates.',
      });
      return;
    }

    const candidateAddress: DeliveryAddress = {
      line1: addressForm.line1.trim(),
      ...(addressForm.line2.trim() ? { line2: addressForm.line2.trim() } : {}),
      ...(addressForm.landmark.trim() ? { landmark: addressForm.landmark.trim() } : {}),
      city: addressForm.city.trim(),
      state: addressForm.state.trim(),
      postalCode: addressForm.postalCode.trim(),
      ...(addressForm.deliveryInstructions.trim()
        ? { deliveryInstructions: addressForm.deliveryInstructions.trim() }
        : {}),
    };

    const parsedAddress = DeliveryAddressSchema.safeParse(candidateAddress);
    if (!parsedAddress.success) {
      setErrorState({
        title: 'Complete your delivery address',
        message:
          parsedAddress.error.issues[0]?.message ??
          'Enter street address line 1, city, state, and postal code.',
      });
      return;
    }

    const effectivePhone = contactPhoneInput.trim() || profile.phone || '';
    if (effectivePhone !== profile.phone) {
      setErrorState({
        title: 'Verified phone number required',
        message: `Contact phone must match your verified account number (${profile.phone}). Update and verify a new number in your account if needed.`,
      });
      return;
    }

    const existingDraft = readCheckoutClientDraft(profile.id);
    writeCheckoutClientDraft({
      userId: profile.id,
      deliveryAddress: parsedAddress.data,
      deliveryLocation: deliveryPin,
      contactPhone: effectivePhone,
      paymentMethod,
      ...(existingDraft?.pendingSubmission && existingDraft.paymentMethod === paymentMethod
        ? { pendingSubmission: existingDraft.pendingSubmission }
        : {}),
      updatedAtIso: new Date().toISOString(),
    });

    void apiFetch<UserSelf>('/api/users/me', {
      method: 'PATCH',
      body: {
        defaultDeliveryAddress: parsedAddress.data,
        defaultDeliveryLocation: deliveryPin,
        expectedVersion: profileVersion,
      },
    })
      .then((res) => {
        setProfileVersion(res.data.version);
      })
      .catch(() => {
        // Non-blocking best-effort persistence; session draft still proceeds to review.
      })
      .finally(() => {
        router.push('/checkout/review');
      });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#3C5750]">Step 1 of 2 · Delivery details</p>
          <h1 className="text-2xl font-semibold tracking-tight text-[#142B26]">
            Delivery address, pin &amp; payment method
          </h1>
          <p className="text-sm text-[#3C5750]">
            Confirm your street address, drop your delivery pin inside the store radius, and review
            an authoritative server quote before placing your order.
          </p>
        </div>

        <Link
          href="/cart"
          className="inline-flex min-h-[44px] shrink-0 items-center whitespace-nowrap rounded-lg border border-[#D8E4DE] bg-white px-4 text-sm font-semibold text-[#142B26] hover:border-[#075E46]"
        >
          Return to cart
        </Link>
      </div>

      {/* Synced cart summary handoff from C04 /cart */}
      <section
        aria-label="Cart items for checkout"
        className="rounded-xl border border-[#D8E4DE] bg-white p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShoppingBag aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
            <h2 className="text-sm font-semibold text-[#142B26]">
              Cart summary · {cartHydrated ? cartStats.totalUnits : 0} unit
              {cartHydrated && cartStats.totalUnits === 1 ? '' : 's'}
            </h2>
          </div>
          {cartHydrated && cartItems.length > 0 && !cartStats.missingPrice ? (
            <span className="qc-tabular text-sm font-semibold text-[#142B26]">
              Estimated subtotal: {formatMinorMoney(cartStats.subtotalMinor, activeCurrency)}
            </span>
          ) : null}
        </div>

        {!cartHydrated ? (
          <p className="mt-2 text-xs text-[#3C5750]">Loading your saved cart items...</p>
        ) : cartItems.length === 0 ? (
          <p className="mt-2 text-xs text-[#3C5750]">
            Your local cart is currently empty. You can still test delivery pin serviceability below
            or{' '}
            <Link href="/products" className="font-semibold text-[#075E46] underline">
              add groceries first
            </Link>
            .
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-[#D8E4DE]/70 border-t border-[#D8E4DE]/70 text-xs">
            {cartItems.map((item) => (
              <li key={item.productId} className="flex items-center justify-between gap-3 py-2">
                <span className="font-medium text-[#142B26]">
                  {item.snapshot?.name ?? `Item ${item.productId.slice(-6)}`}{' '}
                  <span className="qc-tabular text-[#3C5750]">
                    × {item.quantity} · {item.snapshot?.unit ?? 'pack'}
                  </span>
                </span>
                <span className="qc-tabular font-semibold text-[#142B26]">
                  {item.snapshot?.priceMinor !== undefined
                    ? formatMinorMoney(
                        multiplySafeClientMinor(item.snapshot.priceMinor, item.quantity),
                        item.snapshot.currency,
                      )
                    : 'Quoted on server'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Verification readiness */}
      <section className="grid gap-3 rounded-xl border border-[#D8E4DE] bg-white p-4 sm:grid-cols-2 sm:p-5">
        <div className="flex items-start gap-3">
          {emailVerified ? (
            <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#16794B]" />
          ) : (
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#8A4A00]" />
          )}
          <div className="text-sm">
            <p className="font-semibold text-[#142B26]">Email verification</p>
            <p className="text-xs text-[#3C5750]">
              {emailVerified
                ? `Verified (${profile?.email})`
                : 'Email verification is required before requesting a checkout quote.'}
            </p>
            {!emailVerified ? (
              <Link
                href="/verify-email"
                className="mt-1 inline-block text-xs font-semibold text-[#075E46] underline"
              >
                Verify email
              </Link>
            ) : null}
          </div>
        </div>

        <div className="flex items-start gap-3">
          {phoneVerified ? (
            <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#16794B]" />
          ) : (
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#8A4A00]" />
          )}
          <div className="text-sm">
            <p className="font-semibold text-[#142B26]">Verified contact phone</p>
            <p className="qc-tabular text-xs text-[#3C5750]">
              {phoneVerified
                ? `Verified (${profile?.phone})`
                : 'A verified E.164 phone number is required before placing an order.'}
            </p>
            {!phoneVerified ? (
              <Link
                href="/account/verify-phone"
                className="mt-1 inline-block text-xs font-semibold text-[#075E46] underline"
              >
                Verify phone
              </Link>
            ) : null}
          </div>
        </div>
      </section>

      {/* Store open status notice */}
      {storeStatus.kind !== 'configured' ? (
        <section
          role="status"
          className="flex items-start gap-3 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] p-4 text-sm text-[#7C4100]"
        >
          <Clock aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#8A4A00]" />
          <div>
            <p className="font-semibold text-[#7C4100]">Store ordering is not yet configured</p>
            <p className="mt-0.5 text-xs">
              Store pin and delivery rules have not been saved by an administrator yet. Server
              serviceability checks require store configuration first.
            </p>
          </div>
        </section>
      ) : !storeStatus.settings.isAcceptingOrders ? (
        <section
          role="status"
          className="flex items-start gap-3 rounded-xl border border-[#F6D3A8] bg-[#FEF6EE] p-4 text-sm text-[#7C4100]"
        >
          <Clock aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#8A4A00]" />
          <div>
            <p className="font-semibold text-[#7C4100]">
              {storeStatus.settings.name} is not accepting orders right now
            </p>
            <p className="mt-0.5 text-xs">
              {storeStatus.settings.closedReason ??
                'Orders are currently paused or outside business hours.'}{' '}
              You can still verify whether your delivery pin falls inside the{' '}
              {formatDistanceLabel(storeStatus.settings.deliveryRadiusMeters)} delivery area.
            </p>
          </div>
        </section>
      ) : (
        <section
          role="status"
          className="flex items-start gap-3 rounded-xl border border-[#B7E4C7] bg-[#ECFDF3] p-4 text-sm text-[#0E4E31]"
        >
          <ShieldCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-[#16794B]" />
          <div>
            <p className="font-semibold text-[#0E4E31]">
              {storeStatus.settings.name} is open and accepting orders
            </p>
            <p className="qc-tabular mt-0.5 text-xs">
              Delivery radius: {formatDistanceLabel(storeStatus.settings.deliveryRadiusMeters)} ·
              Minimum subtotal:{' '}
              {formatMinorMoney(
                storeStatus.settings.minimumSubtotalMinor,
                storeStatus.settings.currency,
              )}{' '}
              · Free delivery at{' '}
              {formatMinorMoney(
                storeStatus.settings.freeDeliveryThresholdMinor,
                storeStatus.settings.currency,
              )}
            </p>
          </div>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        {/* Left column: Structured Address + Delivery Pin + Payment Method */}
        <div className="space-y-6">
          <section className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div>
              <h2 className="text-lg font-semibold text-[#142B26]">
                Delivery address &amp; contact
              </h2>
              <p className="text-xs text-[#3C5750]">
                Saved as an immutable snapshot on your order receipt once placed.
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label
                  htmlFor="address-line1"
                  className="mb-1.5 block text-sm font-medium text-[#142B26]"
                >
                  Street address / House &amp; flat <span className="text-[#B42318]">*</span>
                </label>
                <input
                  id="address-line1"
                  type="text"
                  autoComplete="address-line1"
                  required
                  maxLength={160}
                  value={addressForm.line1}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, line1: e.target.value }))}
                  placeholder="42 MG Road, Flat 4B"
                  className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>

              <div>
                <label
                  htmlFor="address-line2"
                  className="mb-1.5 block text-sm font-medium text-[#142B26]"
                >
                  Building / Apartment (optional)
                </label>
                <input
                  id="address-line2"
                  type="text"
                  autoComplete="address-line2"
                  maxLength={160}
                  value={addressForm.line2}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, line2: e.target.value }))}
                  placeholder="Tower B, 4th Floor"
                  className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>

              <div>
                <label
                  htmlFor="address-landmark"
                  className="mb-1.5 block text-sm font-medium text-[#142B26]"
                >
                  Landmark (optional)
                </label>
                <input
                  id="address-landmark"
                  type="text"
                  maxLength={120}
                  value={addressForm.landmark}
                  onChange={(e) =>
                    setAddressForm((prev) => ({ ...prev, landmark: e.target.value }))
                  }
                  placeholder="Near Metro Pillar 18"
                  className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>

              <div>
                <label
                  htmlFor="address-city"
                  className="mb-1.5 block text-sm font-medium text-[#142B26]"
                >
                  City <span className="text-[#B42318]">*</span>
                </label>
                <input
                  id="address-city"
                  type="text"
                  autoComplete="address-level2"
                  required
                  maxLength={80}
                  value={addressForm.city}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, city: e.target.value }))}
                  placeholder="Bengaluru"
                  className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>

              <div>
                <label
                  htmlFor="address-state"
                  className="mb-1.5 block text-sm font-medium text-[#142B26]"
                >
                  State <span className="text-[#B42318]">*</span>
                </label>
                <input
                  id="address-state"
                  type="text"
                  autoComplete="address-level1"
                  required
                  maxLength={80}
                  value={addressForm.state}
                  onChange={(e) => setAddressForm((prev) => ({ ...prev, state: e.target.value }))}
                  placeholder="Karnataka"
                  className="min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>

              <div>
                <label
                  htmlFor="address-postal"
                  className="mb-1.5 block text-sm font-medium text-[#142B26]"
                >
                  Postal code <span className="text-[#B42318]">*</span>
                </label>
                <input
                  id="address-postal"
                  type="text"
                  autoComplete="postal-code"
                  required
                  maxLength={20}
                  value={addressForm.postalCode}
                  onChange={(e) =>
                    setAddressForm((prev) => ({ ...prev, postalCode: e.target.value }))
                  }
                  placeholder="560001"
                  className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>

              <div>
                <label
                  htmlFor="checkout-contact-phone"
                  className="mb-1.5 block text-sm font-medium text-[#142B26]"
                >
                  Verified delivery phone <span className="text-[#B42318]">*</span>
                </label>
                <input
                  id="checkout-contact-phone"
                  type="tel"
                  autoComplete="tel"
                  readOnly={Boolean(phoneVerified)}
                  value={contactPhoneInput}
                  onChange={(e) => setContactPhoneInput(e.target.value)}
                  placeholder="+919876543210"
                  className="qc-tabular min-h-[44px] w-full rounded-lg border border-[#D8E4DE] bg-[#F7FAF8] px-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor="address-instructions"
                  className="mb-1.5 block text-sm font-medium text-[#142B26]"
                >
                  Delivery instructions (optional)
                </label>
                <textarea
                  id="address-instructions"
                  rows={2}
                  maxLength={300}
                  value={addressForm.deliveryInstructions}
                  onChange={(e) =>
                    setAddressForm((prev) => ({
                      ...prev,
                      deliveryInstructions: e.target.value,
                    }))
                  }
                  placeholder="Call at the security gate on arrival."
                  className="w-full rounded-lg border border-[#D8E4DE] bg-white p-3 text-sm text-[#142B26] focus:border-[#075E46]"
                />
              </div>
            </div>
          </section>

          <form
            onSubmit={handleCheckServiceability}
            noValidate
            className="space-y-5 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6"
          >
            <div>
              <h2 className="text-lg font-semibold text-[#142B26]">Delivery location pin</h2>
              <p className="text-xs text-[#3C5750]">
                Select your delivery point on the map, use browser location, or enter exact Latitude
                and Longitude coordinates manually.
              </p>
            </div>

            <LeafletPinMap
              idPrefix="checkout-pin"
              label="Delivery destination pin"
              pinDescription="Click the map to place your delivery pin, or type coordinates below."
              value={deliveryPin}
              onChange={(point) => setDeliveryPin(point)}
              allowGeolocation
            />

            <div className="border-t border-[#D8E4DE] pt-4">
              <label
                htmlFor="checkout-subtotal-preview"
                className="mb-1.5 block text-sm font-medium text-[#142B26]"
              >
                Estimated cart subtotal ({activeCurrency})
              </label>
              <input
                id="checkout-subtotal-preview"
                type="text"
                inputMode="decimal"
                value={effectiveSubtotalMajor}
                onChange={(event) => {
                  setManualSubtotalMajor(event.target.value);
                }}
                className="qc-tabular min-h-[44px] w-full max-w-xs rounded-lg border border-[#D8E4DE] bg-white px-3 text-sm text-[#142B26] focus:border-[#075E46]"
              />
              <p className="mt-1 text-xs text-[#3C5750]">
                Preview fee waiver and minimum threshold before obtaining an authoritative server
                quote.
              </p>
            </div>

            <button
              type="submit"
              disabled={checking}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-[#075E46] bg-white px-4 text-sm font-semibold text-[#075E46] hover:bg-[#EBF5F0] disabled:opacity-60"
            >
              <MapPin aria-hidden="true" className="h-4 w-4" />
              <span>{checking ? 'Checking on server...' : 'Check delivery serviceability'}</span>
            </button>
          </form>

          {/* Payment Method Selection */}
          <section className="space-y-3 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6">
            <div>
              <h2 className="text-lg font-semibold text-[#142B26]">Payment method</h2>
              <p className="text-xs text-[#3C5750]">
                Choose whether to pay online with Stripe Checkout or Cash on Delivery.
              </p>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label
                className={`flex items-start gap-3 rounded-xl border p-4 ${
                  paymentMethod === 'cod' && codEnabled
                    ? 'cursor-pointer border-[#075E46] bg-[#EBF5F0]/60'
                    : codEnabled
                      ? 'cursor-pointer border-[#D8E4DE] bg-white'
                      : 'cursor-not-allowed border-[#D8E4DE] bg-[#F7FAF8] opacity-60'
                }`}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value="cod"
                  checked={paymentMethod === 'cod'}
                  disabled={!codEnabled}
                  onChange={() => setPaymentMethod('cod')}
                  className="mt-1 h-4 w-4 accent-[#075E46]"
                />
                <div className="space-y-1 text-sm">
                  <p className="font-semibold text-[#142B26]">Cash on Delivery (COD)</p>
                  <p className="text-xs text-[#3C5750]">
                    {codEnabled
                      ? 'Pay in cash when your order arrives with your handover code.'
                      : 'Currently disabled in Store Settings.'}
                  </p>
                </div>
              </label>

              <label
                className={`flex items-start gap-3 rounded-xl border p-4 ${
                  paymentMethod === 'stripe' && stripeAvailable
                    ? 'cursor-pointer border-[#075E46] bg-[#EBF5F0]/60'
                    : stripeAvailable
                      ? 'cursor-pointer border-[#D8E4DE] bg-white'
                      : 'cursor-not-allowed border-dashed border-[#D8E4DE] bg-[#F7FAF8] opacity-70'
                }`}
              >
                <input
                  type="radio"
                  name="paymentMethod"
                  value="stripe"
                  checked={paymentMethod === 'stripe'}
                  disabled={!stripeAvailable}
                  onChange={() => setPaymentMethod('stripe')}
                  className="mt-1 h-4 w-4 accent-[#075E46]"
                />
                <div className="space-y-1 text-sm">
                  <p className="flex items-center gap-1.5 font-semibold text-[#142B26]">
                    <CreditCard aria-hidden="true" className="h-4 w-4 text-[#075E46]" />
                    <span>Stripe Online Checkout</span>
                  </p>
                  <p className="text-xs text-[#3C5750]">
                    {stripeAvailable
                      ? 'Pay securely via Stripe test-mode hosted Checkout. Order confirms upon verified webhook.'
                      : stripeEnabledInStore
                        ? 'Stripe server credentials are not configured yet.'
                        : 'Enable Stripe in Store Settings to accept card payments.'}
                  </p>
                </div>
              </label>
            </div>
          </section>
        </div>

        {/* Right column: Server serviceability & Proceed CTA */}
        <aside className="space-y-4 rounded-xl border border-[#D8E4DE] bg-white p-5 sm:p-6 lg:sticky lg:top-6 lg:self-start">
          <div>
            <h2 className="text-lg font-semibold text-[#142B26]">Server evaluation summary</h2>
            <p className="text-xs text-[#3C5750]">
              Distance, stock availability, and totals are always calculated on the server.
            </p>
          </div>

          {!evaluation ? (
            <div className="rounded-xl border border-dashed border-[#D8E4DE] bg-[#F7FAF8] p-4 text-xs text-[#3C5750]">
              Drop a delivery pin and optionally run <strong>Check delivery serviceability</strong>{' '}
              for an instant distance &amp; fee preview, or continue straight to the authoritative
              server quote review.
            </div>
          ) : (
            <div className="space-y-3">
              <div
                className={`flex items-start gap-2.5 rounded-xl border p-3.5 text-sm ${
                  evaluation.serviceable
                    ? 'border-[#B7E4C7] bg-[#ECFDF3] text-[#0E4E31]'
                    : 'border-[#F3C5C1] bg-[#FEF3F2] text-[#7A1B14]'
                }`}
              >
                {evaluation.serviceable ? (
                  <CheckCircle2
                    aria-hidden="true"
                    className="mt-0.5 h-4 w-4 shrink-0 text-[#16794B]"
                  />
                ) : (
                  <XCircle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-[#B42318]" />
                )}
                <div>
                  <p className="font-semibold">
                    {evaluation.serviceable ? 'Inside delivery area' : 'Outside delivery area'}
                  </p>
                  <p className="qc-tabular mt-0.5 text-xs">
                    Distance: {formatDistanceLabel(evaluation.distanceMeters)} of{' '}
                    {formatDistanceLabel(evaluation.radiusMeters)} allowed radius.
                  </p>
                </div>
              </div>

              {evaluation.pricing ? (
                <div className="space-y-2.5 rounded-xl border border-[#D8E4DE] bg-[#F7FAF8] p-4 text-sm">
                  <div className="flex items-center justify-between text-xs text-[#3C5750]">
                    <span>Settings snapshot</span>
                    <span className="qc-tabular font-semibold text-[#142B26]">
                      v{evaluation.settingsVersion} · {evaluation.timeZone}
                    </span>
                  </div>

                  <dl className="space-y-1.5 text-sm">
                    <div className="flex items-center justify-between">
                      <dt className="text-[#3C5750]">Subtotal</dt>
                      <dd className="qc-tabular font-medium text-[#142B26]">
                        {formatMinorMoney(
                          evaluation.pricing.subtotalMinor,
                          evaluation.pricing.currency,
                        )}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-[#3C5750]">
                        Delivery fee
                        {evaluation.pricing.qualifiesForFreeDelivery ? ' (Free threshold met)' : ''}
                      </dt>
                      <dd className="qc-tabular font-medium text-[#142B26]">
                        {formatMinorMoney(
                          evaluation.pricing.deliveryFeeMinor,
                          evaluation.pricing.currency,
                        )}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-[#3C5750]">Tax (no unapproved rate)</dt>
                      <dd className="qc-tabular font-medium text-[#142B26]">
                        {formatMinorMoney(evaluation.pricing.taxMinor, evaluation.pricing.currency)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between border-t border-[#D8E4DE] pt-2 text-base font-semibold text-[#142B26]">
                      <dt>Total preview</dt>
                      <dd className="qc-tabular">
                        {formatMinorMoney(
                          evaluation.pricing.totalMinor,
                          evaluation.pricing.currency,
                        )}
                      </dd>
                    </div>
                  </dl>

                  {!evaluation.pricing.meetsMinimumSubtotal ? (
                    <p className="qc-tabular rounded-lg border border-[#F6D3A8] bg-[#FEF6EE] px-3 py-2 text-xs font-medium text-[#7C4100]">
                      Minimum subtotal required:{' '}
                      {formatMinorMoney(
                        evaluation.pricing.minimumSubtotalMinor,
                        evaluation.pricing.currency,
                      )}
                      .
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}

          {errorState ? (
            <FormErrorSummary
              title={errorState.title ?? 'Cannot proceed to quote review'}
              message={errorState.message}
              correlationId={errorState.correlationId}
            />
          ) : null}

          <button
            type="button"
            onClick={handleContinueToReview}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-lg bg-[#075E46] px-5 text-sm font-semibold text-white hover:bg-[#054936]"
          >
            <span>
              {paymentMethod === 'stripe'
                ? 'Review server quote & continue to Stripe'
                : 'Review server quote & place COD order'}
            </span>
            <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </button>

          <p className="text-xs text-[#3C5750]">
            Stock is not reserved yet. Next step locks a verified server quote before creating your
            order.
          </p>
        </aside>
      </div>
    </div>
  );
}
