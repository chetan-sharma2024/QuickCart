import {
  type AdminOrderAllowedActionsDto,
  type OrderAllowedActionsDto,
  type OrderStatus,
  type PaymentMethod,
  type PaymentStatus,
  type ReservationStatus,
} from '@quickcart/contracts';
import type { Types } from 'mongoose';

export const CUSTOMER_CANCELLABLE_STATUSES = [
  'Pending',
  'Confirmed',
  'Preparing',
  'ReadyForPickup',
] as const satisfies readonly OrderStatus[];

export const ADMIN_PRE_PICKUP_CANCELLABLE_STATUSES = [
  'Pending',
  'Confirmed',
  'Preparing',
  'ReadyForPickup',
  'Assigned',
] as const satisfies readonly OrderStatus[];

export const ADMIN_CUSTODY_HELD_STATUSES = [
  'PickedUp',
  'OutForDelivery',
  'DeliveryFailed',
] as const satisfies readonly OrderStatus[];

export const ADMIN_TERMINAL_UNMODIFIABLE_STATUSES = [
  'Delivered',
  'Cancelled',
] as const satisfies readonly OrderStatus[];

export const DEFAULT_CUSTOMER_CANCEL_REASON = 'Cancelled by customer';

export interface OrderActionEligibilityInput {
  orderStatus: OrderStatus;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  primaryPaymentAttemptId?: Types.ObjectId | string | null;
  currentAssignmentId?: Types.ObjectId | string | null;
  deliveryPartnerId?: Types.ObjectId | string | null;
}

export function hasCourierAssignmentLock(
  order: Pick<OrderActionEligibilityInput, 'currentAssignmentId' | 'deliveryPartnerId'>,
): boolean {
  return Boolean(order.currentAssignmentId || order.deliveryPartnerId);
}

export function isPaymentClearedForPreparation(
  order: Pick<
    OrderActionEligibilityInput,
    'paymentMethod' | 'paymentStatus' | 'primaryPaymentAttemptId'
  >,
): boolean {
  if (order.paymentMethod === 'cod') {
    return true;
  }
  return order.paymentStatus === 'Paid' && Boolean(order.primaryPaymentAttemptId);
}

export function deriveCustomerAllowedActions(
  order: OrderActionEligibilityInput,
  reservationStatus?: ReservationStatus | null,
): OrderAllowedActionsDto {
  const canCancel =
    (CUSTOMER_CANCELLABLE_STATUSES as readonly OrderStatus[]).includes(order.orderStatus) &&
    !hasCourierAssignmentLock(order);

  const canPayOnline =
    order.paymentMethod === 'stripe' &&
    order.orderStatus === 'Pending' &&
    order.paymentStatus !== 'Paid' &&
    reservationStatus === 'Active';

  const canTrack =
    Boolean(order.currentAssignmentId) &&
    (order.orderStatus === 'Assigned' ||
      order.orderStatus === 'PickedUp' ||
      order.orderStatus === 'OutForDelivery' ||
      order.orderStatus === 'DeliveryFailed' ||
      order.orderStatus === 'Delivered');

  const canChat = canTrack;

  return {
    canCancel,
    canPayOnline,
    canTrack,
    canChat,
  };
}

export function deriveAdminAllowedActions(
  order: OrderActionEligibilityInput,
): AdminOrderAllowedActionsDto {
  return {
    canConfirm:
      order.orderStatus === 'Pending' &&
      order.paymentMethod === 'cod' &&
      order.paymentStatus === 'Pending',
    canPrepare: order.orderStatus === 'Confirmed' && isPaymentClearedForPreparation(order),
    canReady: order.orderStatus === 'Preparing',
    canCancel: (ADMIN_PRE_PICKUP_CANCELLABLE_STATUSES as readonly OrderStatus[]).includes(
      order.orderStatus,
    ),
  };
}

export type CancellationStockAction = 'release_reserved' | 'return_on_hand' | 'noop';

export function resolveCancellationStockAction(
  reservationStatus: ReservationStatus | null | undefined,
): CancellationStockAction {
  if (reservationStatus === 'Active') {
    return 'release_reserved';
  }
  if (reservationStatus === 'Committed') {
    return 'return_on_hand';
  }
  return 'noop';
}

export type OrderTransitionEvaluation =
  | { allowed: true }
  | {
      allowed: false;
      code:
        'INVALID_TRANSITION' | 'RESERVATION_EXPIRED' | 'CANCELLATION_NOT_ALLOWED' | 'CUSTODY_HELD';
      message: string;
    };

export function evaluateConfirmCodOrderRule(params: {
  order: OrderActionEligibilityInput;
  reservationStatus: ReservationStatus | null | undefined;
  reservationExpiresAt: Date | null | undefined;
  now: Date;
}): OrderTransitionEvaluation {
  if (params.order.paymentMethod !== 'cod') {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION',
      message:
        'Online Stripe orders are confirmed automatically after verified payment settlement.',
    };
  }
  if (params.order.orderStatus !== 'Pending' || params.order.paymentStatus !== 'Pending') {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION',
      message: `Cannot confirm COD order from orderStatus="${params.order.orderStatus}" and paymentStatus="${params.order.paymentStatus}".`,
    };
  }
  if (
    params.reservationStatus !== 'Active' ||
    !params.reservationExpiresAt ||
    params.now.getTime() > params.reservationExpiresAt.getTime()
  ) {
    return {
      allowed: false,
      code: 'RESERVATION_EXPIRED',
      message:
        'Inventory reservation expired before COD confirmation; this order can no longer be confirmed.',
    };
  }
  return { allowed: true };
}

export function evaluatePrepareOrderRule(
  order: OrderActionEligibilityInput,
): OrderTransitionEvaluation {
  if (order.orderStatus !== 'Confirmed') {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION',
      message: `Order must be in "Confirmed" status before starting preparation (current status: "${order.orderStatus}").`,
    };
  }
  if (!isPaymentClearedForPreparation(order)) {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION',
      message:
        'Stripe order cannot enter preparation until primary payment settlement is verified.',
    };
  }
  return { allowed: true };
}

export function evaluateReadyOrderRule(
  order: OrderActionEligibilityInput,
): OrderTransitionEvaluation {
  if (order.orderStatus !== 'Preparing') {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION',
      message: `Order must be in "Preparing" status before marking ReadyForPickup (current status: "${order.orderStatus}").`,
    };
  }
  return { allowed: true };
}

export function evaluateCustomerCancelRule(
  order: OrderActionEligibilityInput,
): OrderTransitionEvaluation {
  if (hasCourierAssignmentLock(order)) {
    return {
      allowed: false,
      code: 'CANCELLATION_NOT_ALLOWED',
      message:
        'Orders with a courier assignment cannot be cancelled directly by the customer. Contact support for assistance.',
    };
  }
  if (!(CUSTOMER_CANCELLABLE_STATUSES as readonly OrderStatus[]).includes(order.orderStatus)) {
    return {
      allowed: false,
      code: 'CANCELLATION_NOT_ALLOWED',
      message: `Order in status "${order.orderStatus}" can no longer be cancelled by the customer.`,
    };
  }
  return { allowed: true };
}

export function evaluateAdminCancelRule(
  order: OrderActionEligibilityInput,
): OrderTransitionEvaluation {
  if ((ADMIN_CUSTODY_HELD_STATUSES as readonly OrderStatus[]).includes(order.orderStatus)) {
    return {
      allowed: false,
      code: 'CUSTODY_HELD',
      message: `Cannot cancel order while courier holds custody in status "${order.orderStatus}". Resolve or return delivery custody first.`,
    };
  }
  if (
    !(ADMIN_PRE_PICKUP_CANCELLABLE_STATUSES as readonly OrderStatus[]).includes(order.orderStatus)
  ) {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION',
      message: `Order in status "${order.orderStatus}" cannot be cancelled.`,
    };
  }
  return { allowed: true };
}
