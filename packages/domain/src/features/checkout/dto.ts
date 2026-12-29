import {
  OrderDetailDtoSchema,
  OrderPaymentSummaryDtoSchema,
  OrderSummaryDtoSchema,
  serializeNullableUtcDate,
  serializeObjectId,
  serializeUtcDate,
  type OrderDetailDto,
  type OrderPaymentSummaryDto,
  type OrderSummaryDto,
  type OrderTimelineEntryDto,
} from '@quickcart/contracts';
import type {
  InventoryReservationRecord,
  OrderRecord,
  OrderStatusHistoryRecord,
  PaymentAttemptRecord,
} from '@quickcart/persistence';
import { deriveCustomerAllowedActions } from '../orders/rules.js';

export function toOrderSummaryDto(order: OrderRecord): OrderSummaryDto {
  let totalUnits = 0;
  for (const item of order.items) {
    totalUnits += item.quantity;
  }

  return OrderSummaryDtoSchema.parse({
    id: serializeObjectId(order._id),
    orderNumber: order.orderNumber,
    orderStatus: order.orderStatus,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    timeZone: order.timeZone,
    itemCount: order.items.length,
    totalUnits,
    totalMinor: order.pricing.totalMinor,
    reservationExpiresAt: serializeUtcDate(order.reservationExpiresAt),
    currentAssignmentId: order.currentAssignmentId
      ? serializeObjectId(order.currentAssignmentId)
      : null,
    confirmedAt: serializeNullableUtcDate(order.confirmedAt ?? null),
    preparingAt: serializeNullableUtcDate(order.preparingAt ?? null),
    readyForPickupAt: serializeNullableUtcDate(order.readyForPickupAt ?? null),
    pickedUpAt: serializeNullableUtcDate(order.pickedUpAt ?? null),
    outForDeliveryAt: serializeNullableUtcDate(order.outForDeliveryAt ?? null),
    deliveredAt: serializeNullableUtcDate(order.deliveredAt ?? null),
    cancelledAt: serializeNullableUtcDate(order.cancelledAt ?? null),
    placedAt: serializeUtcDate(order.placedAt),
    version: order.version,
    createdAt: serializeUtcDate(order.createdAt),
    updatedAt: serializeUtcDate(order.updatedAt),
  });
}

export function toOrderPaymentSummaryDto(
  attempt: PaymentAttemptRecord,
  order: Pick<OrderRecord, 'paymentStatus'> & {
    orderStatus?: OrderRecord['orderStatus'];
    reservationExpiresAt?: Date;
  },
): OrderPaymentSummaryDto {
  const isOpenStripeAttempt =
    attempt.method === 'stripe' &&
    (attempt.status === 'Pending' || attempt.status === 'Processing') &&
    (!order.orderStatus || order.orderStatus === 'Pending') &&
    order.paymentStatus !== 'Paid' &&
    (!order.reservationExpiresAt || order.reservationExpiresAt.getTime() >= Date.now());

  return OrderPaymentSummaryDtoSchema.parse({
    paymentAttemptId: serializeObjectId(attempt._id),
    method: attempt.method,
    provider: attempt.provider,
    paymentStatus: order.paymentStatus,
    attemptStatus: attempt.status,
    amountMinor: attempt.amountMinor,
    currency: attempt.currency,
    checkoutUrl: isOpenStripeAttempt ? (attempt.checkoutUrl ?? null) : null,
    settledAt: serializeNullableUtcDate(attempt.settledAt),
    expiresAt: serializeNullableUtcDate(attempt.expiresAt),
  });
}

export function toOrderTimelineEntryDto(entry: OrderStatusHistoryRecord): OrderTimelineEntryDto {
  return {
    id: serializeObjectId(entry._id),
    fromStatus: entry.fromStatus,
    toStatus: entry.toStatus,
    actorType: entry.actorType,
    actorId: entry.actorId ? serializeObjectId(entry.actorId) : null,
    reason: entry.reason,
    occurredAt: serializeUtcDate(entry.occurredAt),
  };
}

/**
 * Projects full immutable order detail while strictly omitting internal hashes (`payloadHash`,
 * `quoteFingerprint`, `idempotencyKey`), internal media keys (`imagePublicId`), courier payout,
 * and provider-internal fields.
 */
export function toOrderDetailDto(
  order: OrderRecord,
  reservation: InventoryReservationRecord,
  paymentAttempt: PaymentAttemptRecord,
  timeline: readonly OrderStatusHistoryRecord[],
  options: {
    courierName?: string | null;
    includeCheckoutUrl?: boolean;
  } = {},
): OrderDetailDto {
  const paymentSummary = toOrderPaymentSummaryDto(paymentAttempt, order);
  const safePaymentSummary =
    options.includeCheckoutUrl === false
      ? { ...paymentSummary, checkoutUrl: null }
      : paymentSummary;

  return OrderDetailDtoSchema.parse({
    id: serializeObjectId(order._id),
    orderNumber: order.orderNumber,
    customerId: serializeObjectId(order.customerId),
    customerName: order.customerName,
    contactPhone: order.contactPhone,
    orderStatus: order.orderStatus,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    currency: order.currency,
    timeZone: order.timeZone,
    settingsVersion: order.settingsVersion,
    deliveryAddress: {
      line1: order.deliveryAddress.line1,
      ...(order.deliveryAddress.line2 ? { line2: order.deliveryAddress.line2 } : {}),
      ...(order.deliveryAddress.landmark ? { landmark: order.deliveryAddress.landmark } : {}),
      city: order.deliveryAddress.city,
      state: order.deliveryAddress.state,
      postalCode: order.deliveryAddress.postalCode,
      ...(order.deliveryAddress.deliveryInstructions
        ? { deliveryInstructions: order.deliveryAddress.deliveryInstructions }
        : {}),
    },
    deliveryLocation: {
      type: order.deliveryLocation.type,
      coordinates: [order.deliveryLocation.coordinates[0], order.deliveryLocation.coordinates[1]],
    },
    serviceability: {
      distanceMeters: order.serviceability.distanceMeters,
      radiusMeters: order.serviceability.radiusMeters,
    },
    items: order.items.map((item) => ({
      productId: serializeObjectId(item.productId),
      sku: item.sku,
      name: item.name,
      unit: item.unit,
      unitPriceMinor: item.unitPriceMinor,
      ...(item.originalUnitPriceMinor !== null && item.originalUnitPriceMinor !== undefined
        ? { originalUnitPriceMinor: item.originalUnitPriceMinor }
        : {}),
      ...(item.productDiscountMinor !== null && item.productDiscountMinor !== undefined
        ? { productDiscountMinor: item.productDiscountMinor }
        : {}),
      ...(item.discountBadge !== undefined ? { discountBadge: item.discountBadge } : {}),
      quantity: item.quantity,
      lineTotalMinor: item.lineTotalMinor,
      imageUrl: item.imageUrl,
    })),
    pricing: {
      subtotalMinor: order.pricing.subtotalMinor,
      ...(order.pricing.originalSubtotalMinor !== null &&
      order.pricing.originalSubtotalMinor !== undefined
        ? { originalSubtotalMinor: order.pricing.originalSubtotalMinor }
        : {}),
      ...(order.pricing.productDiscountMinor !== null &&
      order.pricing.productDiscountMinor !== undefined
        ? { productDiscountMinor: order.pricing.productDiscountMinor }
        : {}),
      ...(order.pricing.globalOfferId !== undefined
        ? { globalOfferId: order.pricing.globalOfferId }
        : {}),
      ...(order.pricing.globalOfferName !== undefined
        ? { globalOfferName: order.pricing.globalOfferName }
        : {}),
      ...(order.pricing.globalDiscountMinor !== null &&
      order.pricing.globalDiscountMinor !== undefined
        ? { globalDiscountMinor: order.pricing.globalDiscountMinor }
        : {}),
      ...(order.pricing.couponId !== undefined ? { couponId: order.pricing.couponId } : {}),
      ...(order.pricing.couponCode !== undefined ? { couponCode: order.pricing.couponCode } : {}),
      ...(order.pricing.couponDiscountMinor !== null &&
      order.pricing.couponDiscountMinor !== undefined
        ? { couponDiscountMinor: order.pricing.couponDiscountMinor }
        : {}),
      ...(order.pricing.totalDiscountMinor !== null &&
      order.pricing.totalDiscountMinor !== undefined
        ? { totalDiscountMinor: order.pricing.totalDiscountMinor }
        : {}),
      deliveryFeeMinor: order.pricing.deliveryFeeMinor,
      taxMinor: order.pricing.taxMinor,
      totalMinor: order.pricing.totalMinor,
      minimumSubtotalMinor: order.pricing.minimumSubtotalMinor,
      freeDeliveryThresholdMinor: order.pricing.freeDeliveryThresholdMinor,
      qualifiesForFreeDelivery: order.pricing.qualifiesForFreeDelivery,
      taxPolicyVersion: order.pricing.taxPolicyVersion,
    },
    reservation: {
      reservationId: serializeObjectId(reservation._id),
      status: reservation.status,
      reservationMinutes: reservation.reservationMinutes,
      expiresAt: serializeUtcDate(reservation.expiresAt),
      releasedAt: serializeNullableUtcDate(reservation.releasedAt),
      committedAt: serializeNullableUtcDate(reservation.committedAt),
    },
    payment: safePaymentSummary,
    timeline: timeline.map(toOrderTimelineEntryDto),
    allowedActions: deriveCustomerAllowedActions(order, reservation.status),
    currentAssignmentId: order.currentAssignmentId
      ? serializeObjectId(order.currentAssignmentId)
      : null,
    courierId: order.deliveryPartnerId ? serializeObjectId(order.deliveryPartnerId) : null,
    courierName: options.courierName ?? null,
    confirmedAt: serializeNullableUtcDate(order.confirmedAt ?? null),
    preparingAt: serializeNullableUtcDate(order.preparingAt ?? null),
    readyForPickupAt: serializeNullableUtcDate(order.readyForPickupAt ?? null),
    pickedUpAt: serializeNullableUtcDate(order.pickedUpAt ?? null),
    outForDeliveryAt: serializeNullableUtcDate(order.outForDeliveryAt ?? null),
    deliveredAt: serializeNullableUtcDate(order.deliveredAt ?? null),
    cancellationReason: order.cancellationReason,
    cancelledAt: serializeNullableUtcDate(order.cancelledAt),
    cancelledBy: order.cancelledBy ? serializeObjectId(order.cancelledBy) : null,
    placedAt: serializeUtcDate(order.placedAt),
    version: order.version,
    createdAt: serializeUtcDate(order.createdAt),
    updatedAt: serializeUtcDate(order.updatedAt),
  });
}
