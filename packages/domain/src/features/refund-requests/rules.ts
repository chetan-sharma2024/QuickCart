import {
  REFUND_REQUEST_WINDOW_DAYS,
  type RefundRequestEligibilityDto,
  type RefundRequestItemInput,
  type RefundRequestItemSnapshotDto,
  type RefundRequestStatus,
} from '@quickcart/contracts';
import type { OrderRecord } from '@quickcart/persistence';
import { RefundRequestDomainError } from './errors.js';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Pure state-machine guard for the 100% manual refund request workflow.
 * No automatic approvals or AI checks exist; every transition is driven explicitly by an Admin.
 */
export function canTransitionRefundRequestStatus(
  from: RefundRequestStatus,
  to: RefundRequestStatus,
): boolean {
  if (from === 'PENDING') {
    return to === 'APPROVED' || to === 'REFUNDED' || to === 'REJECTED';
  }
  if (from === 'APPROVED') {
    return to === 'REFUNDED';
  }
  return false;
}

/**
 * Pure eligibility evaluation for a customer opening a manual refund request on an order.
 * Eligible cases:
 *  - Delivered orders within `REFUND_REQUEST_WINDOW_DAYS` (7 days) of `deliveredAt`
 *  - Cancelled prepaid (`stripe`) orders that were paid (`Paid` / `RefundFailed`) and not yet fully refunded
 */
export function evaluateRefundRequestEligibilityPure(input: {
  order: Pick<
    OrderRecord,
    'orderStatus' | 'paymentMethod' | 'paymentStatus' | 'deliveredAt' | 'pricing' | 'currency'
  >;
  alreadyRefundedMinor: number;
  hasActiveRequest: boolean;
  now: Date;
  windowDays?: number;
}): RefundRequestEligibilityDto {
  const windowDays = input.windowDays ?? REFUND_REQUEST_WINDOW_DAYS;
  const orderTotalMinor = input.order.pricing.totalMinor;
  const remainingRefundableMinor = Math.max(0, orderTotalMinor - input.alreadyRefundedMinor);

  const base: Omit<RefundRequestEligibilityDto, 'eligible' | 'reasonCode' | 'reasonMessage'> = {
    returnWindowDays: windowDays,
    windowEndsAt: null,
    orderTotalMinor,
    alreadyRefundedMinor: input.alreadyRefundedMinor,
    remainingRefundableMinor,
    hasActiveRequest: input.hasActiveRequest,
    currency: input.order.currency,
  };

  if (input.hasActiveRequest) {
    return {
      ...base,
      eligible: false,
      reasonCode: 'REFUND_REQUEST_DUPLICATE_OPEN',
      reasonMessage: 'An active refund request is already open for this order.',
    };
  }

  if (remainingRefundableMinor <= 0 || input.order.paymentStatus === 'Refunded') {
    return {
      ...base,
      eligible: false,
      reasonCode: 'REFUND_REQUEST_ALREADY_REFUNDED',
      reasonMessage: 'This order has already been fully refunded.',
    };
  }

  if (input.order.orderStatus === 'Delivered') {
    const deliveredAt = input.order.deliveredAt;
    if (!deliveredAt) {
      return {
        ...base,
        eligible: false,
        reasonCode: 'REFUND_REQUEST_NOT_ELIGIBLE',
        reasonMessage: 'Delivery timestamp is unavailable for refund eligibility verification.',
      };
    }
    const windowEndsAt = new Date(deliveredAt.getTime() + windowDays * MS_PER_DAY);
    if (input.now.getTime() > windowEndsAt.getTime()) {
      return {
        ...base,
        windowEndsAt: windowEndsAt.toISOString(),
        eligible: false,
        reasonCode: 'REFUND_REQUEST_NOT_ELIGIBLE',
        reasonMessage: `The ${windowDays}-day refund request window for this delivered order has expired.`,
      };
    }
    return {
      ...base,
      windowEndsAt: windowEndsAt.toISOString(),
      eligible: true,
      reasonCode: null,
      reasonMessage: null,
    };
  }

  if (input.order.orderStatus === 'Cancelled') {
    if (
      input.order.paymentMethod === 'stripe' &&
      (input.order.paymentStatus === 'Paid' || input.order.paymentStatus === 'RefundFailed')
    ) {
      return {
        ...base,
        eligible: true,
        reasonCode: null,
        reasonMessage: null,
      };
    }
    return {
      ...base,
      eligible: false,
      reasonCode: 'REFUND_REQUEST_NOT_ELIGIBLE',
      reasonMessage:
        input.order.paymentMethod === 'cod'
          ? 'Cancelled Cash on Delivery orders have no collected payment to refund.'
          : 'Only paid cancelled online orders that have not been refunded are eligible.',
    };
  }

  return {
    ...base,
    eligible: false,
    reasonCode: 'REFUND_REQUEST_NOT_ELIGIBLE',
    reasonMessage:
      'Refund requests can only be submitted for delivered orders or paid cancelled online orders.',
  };
}

/**
 * Pure server-side refund amount calculation. NEVER trusts a client-supplied amount.
 * Accounts for product offers, global campaigns, and coupon discounts stored on the Order snapshot.
 */
export function computeServerRequestedRefundAmount(input: {
  order: Pick<OrderRecord, 'items' | 'pricing'>;
  isFullOrder: boolean;
  requestedItems: readonly RefundRequestItemInput[];
  remainingRefundableMinor: number;
}): {
  items: RefundRequestItemSnapshotDto[];
  requestedAmountMinor: number;
} {
  const { order, isFullOrder, requestedItems, remainingRefundableMinor } = input;
  if (remainingRefundableMinor <= 0) {
    throw new RefundRequestDomainError({
      httpStatus: 409,
      code: 'REFUND_REQUEST_ALREADY_REFUNDED',
      message: 'This order has no remaining refundable balance.',
    });
  }

  if (isFullOrder) {
    const items: RefundRequestItemSnapshotDto[] = order.items.map((line) => ({
      productId: line.productId.toHexString(),
      title: line.name,
      quantity: line.quantity,
      priceSnapshotMinor: line.unitPriceMinor,
      lineTotalMinor: line.lineTotalMinor,
    }));
    const requestedAmountMinor = Math.min(order.pricing.totalMinor, remainingRefundableMinor);
    if (requestedAmountMinor < 1) {
      throw new RefundRequestDomainError({
        httpStatus: 409,
        code: 'REFUND_REQUEST_AMOUNT_EXCEEDS_PAID',
        message: 'No positive refundable amount remains on this order.',
      });
    }
    return { items, requestedAmountMinor };
  }

  if (requestedItems.length === 0) {
    throw new RefundRequestDomainError({
      httpStatus: 400,
      code: 'REFUND_REQUEST_INVALID_ITEMS',
      message: 'Select at least one affected item or choose Full Order refund.',
    });
  }

  const orderItemsById = new Map(order.items.map((line) => [line.productId.toHexString(), line]));
  const items: RefundRequestItemSnapshotDto[] = [];
  let rawItemsTotalMinor = 0;
  let orderItemsSumMinor = 0;
  for (const line of order.items) {
    orderItemsSumMinor += line.lineTotalMinor;
  }

  for (const reqItem of requestedItems) {
    const ordered = orderItemsById.get(reqItem.productId);
    if (!ordered) {
      throw new RefundRequestDomainError({
        httpStatus: 400,
        code: 'REFUND_REQUEST_INVALID_ITEMS',
        message: 'One or more selected items do not belong to this order.',
      });
    }
    if (reqItem.quantity > ordered.quantity) {
      throw new RefundRequestDomainError({
        httpStatus: 400,
        code: 'REFUND_REQUEST_INVALID_ITEMS',
        message: `Requested quantity (${reqItem.quantity}) for "${ordered.name}" exceeds ordered quantity (${ordered.quantity}).`,
      });
    }
    const lineTotalMinor = ordered.unitPriceMinor * reqItem.quantity;
    rawItemsTotalMinor += lineTotalMinor;
    items.push({
      productId: ordered.productId.toHexString(),
      title: ordered.name,
      quantity: reqItem.quantity,
      priceSnapshotMinor: ordered.unitPriceMinor,
      lineTotalMinor,
    });
  }

  // If a global campaign or coupon lowered Order.pricing.subtotalMinor below sum of item lines,
  // scale partial refund proportionally so customers can never claim more than they actually paid.
  let netRequestedMinor = rawItemsTotalMinor;
  if (orderItemsSumMinor > 0 && order.pricing.subtotalMinor < orderItemsSumMinor) {
    netRequestedMinor = Math.floor(
      (rawItemsTotalMinor * order.pricing.subtotalMinor) / orderItemsSumMinor,
    );
  }

  const requestedAmountMinor = Math.min(
    Math.max(1, netRequestedMinor),
    order.pricing.totalMinor,
    remainingRefundableMinor,
  );

  return { items, requestedAmountMinor };
}
