import crypto from 'node:crypto';
import {
  DEFAULT_QUOTE_TTL_SECONDS,
  addSafeMinor,
  canonicalJsonStringify,
  multiplySafeMinor,
  type ApiErrorDetail,
  type CheckoutInput,
  type CheckoutPolicyNotice,
  type CheckoutQuoteDto,
  type CheckoutQuoteLine,
  type DeliveryAddress,
  type GeoPoint,
  type PaymentMethod,
} from '@quickcart/contracts';
import type {
  CategoryRecord,
  CouponRecord,
  GlobalCampaignRecord,
  GroceryItemRecord,
  StoreSettingsAttrs,
} from '@quickcart/persistence';
import {
  calculateStackedDiscountsPure,
  evaluateCouponEligibility,
  evaluateProductOfferPrice,
} from '../offers/rules.js';
import {
  calculateOrderPricingForSubtotal,
  evaluateDeliveryRadius,
  evaluateStoreOpenState,
} from '../store-settings/rules.js';
import { CheckoutDomainError } from './errors.js';

export const STAGE_07_ENABLED_PAYMENT_METHODS: readonly PaymentMethod[] = ['cod'];

export const RESERVATION_EXPIRY_REASON =
  'Reservation expired automatically because confirmation window elapsed.';

const ORDER_NUMBER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeDeliveryAddress(address: DeliveryAddress): DeliveryAddress {
  return {
    line1: address.line1.trim(),
    ...(address.line2 && address.line2.trim().length > 0 ? { line2: address.line2.trim() } : {}),
    ...(address.landmark && address.landmark.trim().length > 0
      ? { landmark: address.landmark.trim() }
      : {}),
    city: address.city.trim(),
    state: address.state.trim(),
    postalCode: address.postalCode.trim(),
    ...(address.deliveryInstructions && address.deliveryInstructions.trim().length > 0
      ? { deliveryInstructions: address.deliveryInstructions.trim() }
      : {}),
  };
}

export function buildCheckoutPolicyNotices(
  settings: Pick<StoreSettingsAttrs, 'taxPolicyVersion' | 'reservationMinutes'>,
  quoteTtlSeconds: number,
): CheckoutPolicyNotice[] {
  const notices: CheckoutPolicyNotice[] = [];
  if (!settings.taxPolicyVersion) {
    notices.push({
      code: 'D02_TAX_ZERO_PENDING_APPROVAL',
      message: 'Tax is recorded at 0 minor units until store tax policy approval is configured.',
    });
  }
  notices.push({
    code: 'QUOTE_TTL_NOTICE',
    message: `Quoted prices and terms remain valid for ${quoteTtlSeconds} seconds before order placement.`,
  });
  notices.push({
    code: 'RESERVATION_WINDOW_NOTICE',
    message: `Stock is held for ${settings.reservationMinutes} minutes while awaiting confirmation.`,
  });
  return notices;
}

export function generateHumanOrderNumber(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';

  const randomBytes = crypto.randomBytes(8);
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    const byte = randomBytes[i] ?? 0;
    suffix += ORDER_NUMBER_ALPHABET[byte % ORDER_NUMBER_ALPHABET.length] ?? 'X';
  }
  return `QC-${year}${month}${day}-${suffix}`;
}

export interface QuoteFingerprintLinePayload {
  productId: string;
  categoryId: string;
  sku: string;
  name: string;
  unit: string;
  unitPriceMinor: number;
  quantity: number;
  lineTotalMinor: number;
  imageUrl: string;
  imagePublicId: string;
}

export interface QuoteFingerprintInput {
  customerId: string;
  validUntil: string;
  settingsVersion: number;
  currency: string;
  timeZone: string;
  minimumSubtotalMinor: number;
  deliveryFeeMinor: number;
  freeDeliveryThresholdMinor: number;
  deliveryRadiusMeters: number;
  reservationMinutes: number;
  taxMinor: number;
  taxPolicyVersion: string | null;
  paymentMethod: PaymentMethod;
  contactPhone: string;
  deliveryAddress: DeliveryAddress;
  deliveryLocation: GeoPoint;
  items: QuoteFingerprintLinePayload[];
  subtotalMinor: number;
  originalSubtotalMinor?: number;
  productDiscountMinor?: number;
  globalOfferId?: string | null;
  globalDiscountMinor?: number;
  couponId?: string | null;
  couponCode?: string | null;
  couponDiscountMinor?: number;
  totalMinor: number;
}

export function computeOrderQuoteFingerprint(
  payload: QuoteFingerprintInput,
  hmacKey: string,
): string {
  const canonicalPayload = {
    ...payload,
    items: [...payload.items].sort((a, b) => a.productId.localeCompare(b.productId)),
  };
  return crypto
    .createHmac('sha256', hmacKey)
    .update(canonicalJsonStringify(canonicalPayload), 'utf8')
    .digest('hex');
}

export interface PureQuoteEvaluationInput {
  customerId: string;
  settings: StoreSettingsAttrs;
  checkoutInput: CheckoutInput;
  productsById: ReadonlyMap<string, GroceryItemRecord>;
  categoriesById: ReadonlyMap<string, CategoryRecord>;
  globalCampaign?: GlobalCampaignRecord | null;
  coupon?: CouponRecord | null;
  hmacKey: string;
  now: Date;
  quoteTtlSeconds?: number;
  validUntilOverride?: string;
  stripeProviderReady?: boolean;
}

export interface EvaluatedCheckoutInternalItem {
  quoteLine: CheckoutQuoteLine;
  imagePublicId: string;
}

export interface PureQuoteEvaluationOutput {
  quote: CheckoutQuoteDto;
  internalItems: EvaluatedCheckoutInternalItem[];
}

export function evaluateCheckoutQuotePure(
  input: PureQuoteEvaluationInput,
): PureQuoteEvaluationOutput {
  const { settings, checkoutInput, now } = input;
  const quoteTtlSeconds = input.quoteTtlSeconds ?? DEFAULT_QUOTE_TTL_SECONDS;
  const normalizedAddress = normalizeDeliveryAddress(checkoutInput.deliveryAddress);

  if (!settings.location) {
    throw new CheckoutDomainError({
      httpStatus: 409,
      code: 'STORE_UNCONFIGURED',
      message: 'Store location and delivery zone are not configured yet.',
    });
  }

  const openState = evaluateStoreOpenState(
    {
      location: settings.location,
      isOrderingEnabled: settings.isOrderingEnabled,
      ...(settings.closedReason ? { closedReason: settings.closedReason } : {}),
      businessHours: settings.businessHours,
      timeZone: settings.timeZone,
      enabledPaymentMethods: settings.enabledPaymentMethods,
    },
    now,
  );

  if (!openState.isAcceptingOrders) {
    throw new CheckoutDomainError({
      httpStatus: 409,
      code: 'STORE_CLOSED',
      message: openState.closedReason ?? 'Store is not accepting orders right now.',
    });
  }

  if (!settings.enabledPaymentMethods.includes(checkoutInput.paymentMethod)) {
    throw new CheckoutDomainError({
      httpStatus: 409,
      code: 'PAYMENT_METHOD_DISABLED',
      message: `Payment method "${checkoutInput.paymentMethod}" is currently disabled in Store Settings.`,
      details: [
        {
          field: 'paymentMethod',
          code: 'PAYMENT_METHOD_DISABLED',
          message: 'Select a payment method currently enabled by the store.',
        },
      ],
    });
  }

  if (checkoutInput.paymentMethod === 'stripe' && !input.stripeProviderReady) {
    throw new CheckoutDomainError({
      httpStatus: 409,
      code: 'PROVIDER_NOT_READY',
      message:
        'Stripe online checkout is temporarily unavailable until server Stripe credentials are configured.',
      details: [
        {
          field: 'paymentMethod',
          code: 'PROVIDER_NOT_READY',
          message: 'Stripe payment gateway credentials are not ready.',
        },
      ],
    });
  }

  const radiusEval = evaluateDeliveryRadius(
    settings.location,
    checkoutInput.deliveryLocation,
    settings.deliveryRadiusMeters,
  );

  if (!radiusEval.serviceable) {
    throw new CheckoutDomainError({
      httpStatus: 409,
      code: 'OUTSIDE_SERVICE_AREA',
      message: `Delivery destination is outside the ${radiusEval.radiusMeters}m store radius (measured ${radiusEval.distanceMeters}m).`,
      details: [
        {
          field: 'deliveryLocation',
          code: 'OUTSIDE_SERVICE_AREA',
          message: `Move your delivery pin within ${radiusEval.radiusMeters}m of the store.`,
        },
      ],
    });
  }

  const sortedInputs = [...checkoutInput.items].sort((a, b) =>
    a.productId.localeCompare(b.productId),
  );

  const unavailableDetails: ApiErrorDetail[] = [];
  const stockConflictDetails: ApiErrorDetail[] = [];
  const internalItems: EvaluatedCheckoutInternalItem[] = [];
  const fingerprintItems: QuoteFingerprintLinePayload[] = [];
  const offerCalcLines: Array<{
    priceMinor: number;
    quantity: number;
    offer?: GroceryItemRecord['offer'];
  }> = [];
  let originalSubtotalMinor = 0;

  for (const lineInput of sortedInputs) {
    const product = input.productsById.get(lineInput.productId);
    if (!product || !product.isActive || !product.isSellable) {
      unavailableDetails.push({
        field: 'items',
        code: 'ITEM_UNAVAILABLE',
        productId: lineInput.productId,
        message: 'One or more grocery items are no longer active or available for sale.',
      });
      continue;
    }

    const category = input.categoriesById.get(product.categoryId.toHexString());
    if (!category || !category.isActive) {
      unavailableDetails.push({
        field: 'items',
        code: 'ITEM_UNAVAILABLE',
        productId: lineInput.productId,
        message: `"${product.name}" belongs to an inactive category and cannot be ordered.`,
      });
      continue;
    }

    const available = Math.max(0, product.onHand - product.reserved);
    if (available < lineInput.quantity) {
      stockConflictDetails.push({
        field: 'items',
        code: 'STOCK_CONFLICT',
        productId: lineInput.productId,
        message:
          available === 0
            ? `"${product.name}" is currently out of stock.`
            : `"${product.name}" only has ${available} unit${available === 1 ? '' : 's'} available (requested ${lineInput.quantity}).`,
      });
      continue;
    }

    const offerEval = evaluateProductOfferPrice(
      product.priceMinor,
      product.offer,
      settings.currency,
      now,
    );
    const originalLineTotalMinor = multiplySafeMinor(product.priceMinor, lineInput.quantity);
    const lineTotalMinor = multiplySafeMinor(offerEval.effectiveUnitPriceMinor, lineInput.quantity);
    const lineDiscountMinor = multiplySafeMinor(offerEval.unitDiscountMinor, lineInput.quantity);
    originalSubtotalMinor = addSafeMinor(originalSubtotalMinor, originalLineTotalMinor);

    offerCalcLines.push({
      priceMinor: product.priceMinor,
      quantity: lineInput.quantity,
      offer: product.offer,
    });

    const quoteLine: CheckoutQuoteLine = {
      productId: product._id.toHexString(),
      sku: product.sku,
      name: product.name,
      unit: product.unit,
      categoryId: category._id.toHexString(),
      categoryName: category.name,
      imageUrl: product.imageUrl,
      unitPriceMinor: offerEval.effectiveUnitPriceMinor,
      ...(offerEval.hasActiveOffer
        ? {
            originalUnitPriceMinor: product.priceMinor,
            productDiscountMinor: lineDiscountMinor,
            discountBadge: offerEval.badgeText,
            originalLineTotalMinor,
          }
        : {}),
      quantity: lineInput.quantity,
      lineTotalMinor,
      currency: settings.currency,
    };

    internalItems.push({
      quoteLine,
      imagePublicId: product.imagePublicId,
    });

    fingerprintItems.push({
      productId: quoteLine.productId,
      categoryId: quoteLine.categoryId,
      sku: quoteLine.sku,
      name: quoteLine.name,
      unit: quoteLine.unit,
      unitPriceMinor: quoteLine.unitPriceMinor,
      quantity: quoteLine.quantity,
      lineTotalMinor: quoteLine.lineTotalMinor,
      imageUrl: quoteLine.imageUrl,
      imagePublicId: product.imagePublicId,
    });
  }

  if (unavailableDetails.length > 0) {
    throw new CheckoutDomainError({
      httpStatus: 409,
      code: 'ITEM_UNAVAILABLE',
      message: unavailableDetails[0]?.message ?? 'One or more cart items are unavailable.',
      details: unavailableDetails,
    });
  }

  if (stockConflictDetails.length > 0) {
    throw new CheckoutDomainError({
      httpStatus: 409,
      code: 'STOCK_CONFLICT',
      message: stockConflictDetails[0]?.message ?? 'Insufficient available stock for cart items.',
      details: stockConflictDetails,
    });
  }

  // Store minimum subtotal is enforced on original MRP cart subtotal so active offers
  // never unexpectedly block a shopper who met the store minimum before discounts.
  const minimumCheck = calculateOrderPricingForSubtotal(settings, originalSubtotalMinor);
  if (!minimumCheck.meetsMinimumSubtotal) {
    throw new CheckoutDomainError({
      httpStatus: 409,
      code: 'MINIMUM_NOT_MET',
      message: `Order subtotal (${minimumCheck.subtotalMinor} ${minimumCheck.currency} minor units) is below the minimum subtotal (${minimumCheck.minimumSubtotalMinor}).`,
      details: [
        {
          field: 'items',
          code: 'MINIMUM_NOT_MET',
          message: `Minimum order subtotal of ${minimumCheck.minimumSubtotalMinor} minor units is required.`,
        },
      ],
    });
  }

  // Evaluate Tier 1 (Product Offers) + Tier 2 (Single active Global Campaign)
  const preCouponBreakdown = calculateStackedDiscountsPure({
    lines: offerCalcLines,
    globalCampaign: input.globalCampaign ?? null,
    couponDiscountMinor: 0,
    currency: settings.currency,
    now,
  });

  // Evaluate Tier 3 (Optional Coupon Code)
  let couponDiscountMinor = 0;
  let couponId: string | null = null;
  let couponCodeApplied: string | null = null;

  if (checkoutInput.couponCode) {
    if (!input.coupon) {
      throw new CheckoutDomainError({
        httpStatus: 404,
        code: 'COUPON_NOT_FOUND',
        message: `Coupon code "${checkoutInput.couponCode}" was not found.`,
        details: [
          {
            field: 'couponCode',
            code: 'COUPON_NOT_FOUND',
            message: 'Enter a valid coupon code or remove it before requesting a quote.',
          },
        ],
      });
    }

    const couponEval = evaluateCouponEligibility({
      coupon: input.coupon,
      userId: input.customerId,
      eligibleSubtotalMinor: preCouponBreakdown.afterGlobalSubtotalMinor,
      currency: settings.currency,
      now,
    });

    if (!couponEval.eligible) {
      throw new CheckoutDomainError({
        httpStatus: 409,
        code: couponEval.code,
        message: couponEval.message,
        details: [
          {
            field: 'couponCode',
            code: couponEval.code,
            message: couponEval.message,
          },
        ],
      });
    }

    couponDiscountMinor = couponEval.discountMinor;
    couponId = input.coupon._id.toHexString();
    couponCodeApplied = input.coupon.code;
  }

  const finalBreakdown = calculateStackedDiscountsPure({
    lines: offerCalcLines,
    globalCampaign: input.globalCampaign ?? null,
    couponDiscountMinor,
    couponId,
    couponCode: couponCodeApplied,
    currency: settings.currency,
    now,
  });

  const netSubtotalMinor = Math.max(1, finalBreakdown.finalSubtotalMinor);
  const pricingPreview = calculateOrderPricingForSubtotal(settings, netSubtotalMinor);

  const validUntil =
    input.validUntilOverride ?? new Date(now.getTime() + quoteTtlSeconds * 1000).toISOString();
  const taxPolicyVersion = settings.taxPolicyVersion ?? null;

  const quoteFingerprint = computeOrderQuoteFingerprint(
    {
      customerId: input.customerId,
      validUntil,
      settingsVersion: settings.version,
      currency: pricingPreview.currency,
      timeZone: pricingPreview.timeZone,
      minimumSubtotalMinor: pricingPreview.minimumSubtotalMinor,
      deliveryFeeMinor: pricingPreview.deliveryFeeMinor,
      freeDeliveryThresholdMinor: pricingPreview.freeDeliveryThresholdMinor,
      deliveryRadiusMeters: settings.deliveryRadiusMeters,
      reservationMinutes: settings.reservationMinutes,
      taxMinor: pricingPreview.taxMinor,
      taxPolicyVersion,
      paymentMethod: checkoutInput.paymentMethod,
      contactPhone: checkoutInput.contactPhone.trim(),
      deliveryAddress: normalizedAddress,
      deliveryLocation: checkoutInput.deliveryLocation,
      items: fingerprintItems,
      subtotalMinor: pricingPreview.subtotalMinor,
      originalSubtotalMinor: finalBreakdown.originalSubtotalMinor,
      productDiscountMinor: finalBreakdown.productDiscountMinor,
      globalOfferId: finalBreakdown.globalOfferId ?? null,
      globalDiscountMinor: finalBreakdown.globalDiscountMinor,
      couponId: finalBreakdown.couponId ?? null,
      couponCode: finalBreakdown.couponCode ?? null,
      couponDiscountMinor: finalBreakdown.couponDiscountMinor,
      totalMinor: pricingPreview.totalMinor,
    },
    input.hmacKey,
  );

  return {
    quote: {
      quoteFingerprint,
      settingsVersion: settings.version,
      quotedAt: now.toISOString(),
      validUntil,
      quoteTtlSeconds,
      reservationMinutes: settings.reservationMinutes,
      paymentMethod: checkoutInput.paymentMethod,
      contactPhone: checkoutInput.contactPhone.trim(),
      deliveryAddress: normalizedAddress,
      deliveryLocation: checkoutInput.deliveryLocation,
      serviceability: {
        serviceable: true,
        distanceMeters: radiusEval.distanceMeters,
        radiusMeters: radiusEval.radiusMeters,
        storeName: settings.name,
      },
      items: internalItems.map((entry) => entry.quoteLine),
      pricing: {
        currency: pricingPreview.currency,
        timeZone: pricingPreview.timeZone,
        subtotalMinor: pricingPreview.subtotalMinor,
        originalSubtotalMinor: finalBreakdown.originalSubtotalMinor,
        productDiscountMinor: finalBreakdown.productDiscountMinor,
        globalOfferId: finalBreakdown.globalOfferId ?? null,
        globalOfferName: finalBreakdown.globalOfferName ?? null,
        globalDiscountMinor: finalBreakdown.globalDiscountMinor,
        couponId: finalBreakdown.couponId ?? null,
        couponCode: finalBreakdown.couponCode ?? null,
        couponDiscountMinor: finalBreakdown.couponDiscountMinor,
        totalDiscountMinor: finalBreakdown.totalDiscountMinor,
        minimumSubtotalMinor: pricingPreview.minimumSubtotalMinor,
        meetsMinimumSubtotal: true,
        deliveryFeeMinor: pricingPreview.deliveryFeeMinor,
        freeDeliveryThresholdMinor: pricingPreview.freeDeliveryThresholdMinor,
        qualifiesForFreeDelivery: pricingPreview.qualifiesForFreeDelivery,
        taxMinor: pricingPreview.taxMinor,
        totalMinor: pricingPreview.totalMinor,
        taxPolicyVersion,
      },
      policyNotices: buildCheckoutPolicyNotices(settings, quoteTtlSeconds),
    },
    internalItems,
  };
}
