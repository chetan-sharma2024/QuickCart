import {
  type AssignmentStatus,
  type CustodyStatus,
  type OrderStatus,
  type UserRole,
  type UserStatus,
} from '@quickcart/contracts';
import { isUserOnline } from '@quickcart/persistence';
import type { Types } from 'mongoose';
import { ADMIN_CUSTODY_HELD_STATUSES } from '../orders/rules.js';

export type DispatchRuleEvaluation =
  | { allowed: true }
  | {
      allowed: false;
      code:
        | 'INVALID_TRANSITION'
        | 'ACTIVE_ASSIGNMENT_EXISTS'
        | 'ASSIGNMENT_NOT_FOUND'
        | 'CUSTODY_HELD'
        | 'ASSIGNMENT_TAKEN'
        | 'ASSIGNMENT_REVOKED'
        | 'OFFER_EXPIRED'
        | 'OFFER_CLOSED';
      message: string;
    };

export interface DispatchOrderLike {
  _id: Types.ObjectId;
  orderStatus: OrderStatus;
  currentAssignmentId?: Types.ObjectId | null;
  deliveryPartnerId?: Types.ObjectId | null;
}

export interface DispatchAssignmentLike {
  _id: Types.ObjectId;
  orderId: Types.ObjectId;
  status: AssignmentStatus;
  isActive: boolean;
  assignedTo: Types.ObjectId | null;
  custodyStatus: CustodyStatus;
  expiresAt: Date;
  pickedUpAt?: Date | null;
  startedAt?: Date | null;
}

export function evaluateAdminDispatchRule(
  order: DispatchOrderLike,
  activeAssignment: DispatchAssignmentLike | null,
): DispatchRuleEvaluation {
  if (order.orderStatus !== 'ReadyForPickup') {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION',
      message: `Order must be ReadyForPickup before dispatch (current status: "${order.orderStatus}").`,
    };
  }
  if (order.currentAssignmentId || order.deliveryPartnerId || activeAssignment) {
    return {
      allowed: false,
      code: 'ACTIVE_ASSIGNMENT_EXISTS',
      message: 'This order already has an active delivery assignment attempt.',
    };
  }
  return { allowed: true };
}

export function evaluateAdminRevokeRule(
  order: DispatchOrderLike,
  assignment: DispatchAssignmentLike | null,
): DispatchRuleEvaluation {
  if (!assignment || !assignment.orderId.equals(order._id)) {
    return {
      allowed: false,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found for this order.',
    };
  }

  if (
    (ADMIN_CUSTODY_HELD_STATUSES as readonly OrderStatus[]).includes(order.orderStatus) ||
    assignment.status === 'Failed' ||
    assignment.custodyStatus === 'Held'
  ) {
    return {
      allowed: false,
      code: 'CUSTODY_HELD',
      message: 'Cannot revoke assignment after courier pickup or while courier custody is held.',
    };
  }

  if (
    !assignment.isActive ||
    (assignment.status !== 'Open' && assignment.status !== 'Assigned') ||
    !order.currentAssignmentId?.equals(assignment._id) ||
    (order.orderStatus !== 'ReadyForPickup' && order.orderStatus !== 'Assigned')
  ) {
    return {
      allowed: false,
      code: 'INVALID_TRANSITION',
      message: `Delivery assignment in status "${assignment.status}" cannot be revoked from order status "${order.orderStatus}".`,
    };
  }

  return { allowed: true };
}

export interface CourierOperationalEligibilityInput {
  role: UserRole;
  status: UserStatus;
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  isAvailable: boolean;
  lastSeenAt: Date | null;
  activeOrderId: Types.ObjectId | null;
  activeAssignmentId: Types.ObjectId | null;
}

export type CourierEligibilityCheckResult =
  | {
      eligible: true;
      isOnline: true;
    }
  | {
      eligible: false;
      isOnline: boolean;
      code: 'COURIER_BUSY' | 'COURIER_INELIGIBLE';
      message: string;
    };

export function evaluateCourierOperationalEligibility(params: {
  courier: CourierOperationalEligibilityInput;
  now: Date;
  heartbeatCutoffSeconds: number;
}): CourierEligibilityCheckResult {
  const { courier, now, heartbeatCutoffSeconds } = params;
  const online = isUserOnline(courier.lastSeenAt, courier.status, now, heartbeatCutoffSeconds);

  if (courier.activeOrderId !== null || courier.activeAssignmentId !== null) {
    return {
      eligible: false,
      isOnline: online,
      code: 'COURIER_BUSY',
      message: 'Complete or resolve your current active assignment before claiming another offer.',
    };
  }

  if (
    courier.role !== 'delivery' ||
    courier.status !== 'Active' ||
    courier.emailVerifiedAt === null ||
    courier.phoneVerifiedAt === null
  ) {
    return {
      eligible: false,
      isOnline: online,
      code: 'COURIER_INELIGIBLE',
      message: 'Courier account is not active and verified for dispatch claims.',
    };
  }

  if (!courier.isAvailable) {
    return {
      eligible: false,
      isOnline: online,
      code: 'COURIER_INELIGIBLE',
      message: 'Set your availability status to Available before claiming delivery offers.',
    };
  }

  if (!online) {
    return {
      eligible: false,
      isOnline: false,
      code: 'COURIER_INELIGIBLE',
      message: 'Active realtime heartbeat is required to claim delivery offers.',
    };
  }

  return {
    eligible: true,
    isOnline: true,
  };
}

export function evaluateOfferClaimability(params: {
  assignment: DispatchAssignmentLike;
  order: DispatchOrderLike;
  now: Date;
}): DispatchRuleEvaluation {
  const { assignment, order, now } = params;

  if (assignment.status === 'Assigned') {
    return {
      allowed: false,
      code: 'ASSIGNMENT_TAKEN',
      message: 'This delivery offer has already been claimed by another courier.',
    };
  }

  if (assignment.status === 'Cancelled') {
    return {
      allowed: false,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This delivery offer was revoked before claim.',
    };
  }

  if (
    assignment.status === 'Expired' ||
    (assignment.status === 'Open' && assignment.expiresAt.getTime() <= now.getTime())
  ) {
    return {
      allowed: false,
      code: 'OFFER_EXPIRED',
      message: 'This delivery offer has expired.',
    };
  }

  if (
    !assignment.isActive ||
    assignment.status !== 'Open' ||
    order.orderStatus !== 'ReadyForPickup' ||
    !order.currentAssignmentId?.equals(assignment._id)
  ) {
    return {
      allowed: false,
      code: 'OFFER_CLOSED',
      message: 'This delivery offer is no longer available.',
    };
  }

  return { allowed: true };
}

export type Stage12AssignmentTransitionErrorCode =
  'ASSIGNMENT_NOT_FOUND' | 'ASSIGNMENT_REVOKED' | 'CUSTODY_MISMATCH' | 'INVALID_TRANSITION';

export type Stage12RuleEvaluation =
  | { allowed: true }
  | {
      allowed: false;
      httpStatus: 403 | 404 | 409;
      code: Stage12AssignmentTransitionErrorCode | 'FORBIDDEN';
      message: string;
    };

export function evaluateCourierPickupRule(params: {
  order: DispatchOrderLike;
  assignment: DispatchAssignmentLike;
  courierId: Types.ObjectId;
}): Stage12RuleEvaluation {
  const { order, assignment, courierId } = params;
  if (!assignment.orderId.equals(order._id) || !order.currentAssignmentId?.equals(assignment._id)) {
    return {
      allowed: false,
      httpStatus: 409,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This delivery assignment is no longer attached to the order.',
    };
  }
  if (!assignment.assignedTo?.equals(courierId) || !order.deliveryPartnerId?.equals(courierId)) {
    return {
      allowed: false,
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'You are not the courier assigned to this delivery.',
    };
  }
  if (assignment.status === 'Cancelled' || !assignment.isActive) {
    return {
      allowed: false,
      httpStatus: 409,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This delivery assignment has already been closed or revoked.',
    };
  }
  if (
    order.orderStatus !== 'Assigned' ||
    assignment.custodyStatus !== 'None' ||
    Boolean(assignment.pickedUpAt)
  ) {
    return {
      allowed: false,
      httpStatus: 409,
      code: 'INVALID_TRANSITION',
      message: `Pickup is only allowed from Assigned status before pickup (current orderStatus="${order.orderStatus}", custodyStatus="${assignment.custodyStatus}").`,
    };
  }
  return { allowed: true };
}

export function evaluateCourierStartTripRule(params: {
  order: DispatchOrderLike;
  assignment: DispatchAssignmentLike;
  courierId: Types.ObjectId;
}): Stage12RuleEvaluation {
  const { order, assignment, courierId } = params;
  if (!assignment.orderId.equals(order._id) || !order.currentAssignmentId?.equals(assignment._id)) {
    return {
      allowed: false,
      httpStatus: 409,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This delivery assignment is no longer attached to the order.',
    };
  }
  if (!assignment.assignedTo?.equals(courierId) || !order.deliveryPartnerId?.equals(courierId)) {
    return {
      allowed: false,
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'You are not the courier assigned to this delivery.',
    };
  }
  if (assignment.status === 'Cancelled' || !assignment.isActive) {
    return {
      allowed: false,
      httpStatus: 409,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This delivery assignment is no longer active.',
    };
  }
  if (
    order.orderStatus !== 'PickedUp' ||
    assignment.custodyStatus !== 'Held' ||
    !assignment.pickedUpAt ||
    Boolean(assignment.startedAt)
  ) {
    return {
      allowed: false,
      httpStatus: 409,
      code: 'INVALID_TRANSITION',
      message: `Trip can only be started after physical pickup (current orderStatus="${order.orderStatus}").`,
    };
  }
  return { allowed: true };
}

export function evaluateCourierFailRule(params: {
  order: DispatchOrderLike;
  assignment: DispatchAssignmentLike;
  courierId: Types.ObjectId;
}): Stage12RuleEvaluation {
  const { order, assignment, courierId } = params;
  if (!assignment.orderId.equals(order._id) || !order.currentAssignmentId?.equals(assignment._id)) {
    return {
      allowed: false,
      httpStatus: 409,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This delivery assignment is no longer attached to the order.',
    };
  }
  if (!assignment.assignedTo?.equals(courierId) || !order.deliveryPartnerId?.equals(courierId)) {
    return {
      allowed: false,
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'You are not the courier assigned to this delivery.',
    };
  }
  if (!assignment.isActive || assignment.status !== 'Assigned') {
    return {
      allowed: false,
      httpStatus: 409,
      code: 'INVALID_TRANSITION',
      message: `Delivery failure cannot be reported when assignment status is "${assignment.status}".`,
    };
  }
  if (
    (order.orderStatus !== 'PickedUp' && order.orderStatus !== 'OutForDelivery') ||
    assignment.custodyStatus !== 'Held' ||
    !assignment.pickedUpAt
  ) {
    return {
      allowed: false,
      httpStatus: 409,
      code: 'INVALID_TRANSITION',
      message: `Delivery failure can only be recorded after pickup (current orderStatus="${order.orderStatus}").`,
    };
  }
  return { allowed: true };
}

export function evaluateAdminResolveFailureRule(params: {
  order: DispatchOrderLike;
  assignment: DispatchAssignmentLike | null;
}): Stage12RuleEvaluation {
  const { order, assignment } = params;
  if (!assignment || !assignment.orderId.equals(order._id)) {
    return {
      allowed: false,
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found for this order.',
    };
  }

  const isFailedFlow =
    order.orderStatus === 'DeliveryFailed' &&
    Boolean(order.currentAssignmentId?.equals(assignment._id)) &&
    assignment.status === 'Failed' &&
    !assignment.isActive;

  const isHeldCustodyOverride =
    (order.orderStatus === 'PickedUp' || order.orderStatus === 'OutForDelivery') &&
    Boolean(order.currentAssignmentId?.equals(assignment._id)) &&
    assignment.status === 'Assigned' &&
    assignment.isActive &&
    Boolean(assignment.pickedUpAt);

  if (!isFailedFlow && !isHeldCustodyOverride) {
    if (
      order.orderStatus !== 'DeliveryFailed' &&
      order.orderStatus !== 'PickedUp' &&
      order.orderStatus !== 'OutForDelivery'
    ) {
      return {
        allowed: false,
        httpStatus: 409,
        code: 'INVALID_TRANSITION',
        message: `Failure resolution is only valid for DeliveryFailed or held-custody PickedUp/OutForDelivery orders (current orderStatus="${order.orderStatus}").`,
      };
    }
    return {
      allowed: false,
      httpStatus: 409,
      code: 'INVALID_TRANSITION',
      message:
        'Specified assignment is not the active failed or held-custody attempt requiring custody resolution.',
    };
  }

  if (assignment.custodyStatus !== 'Held') {
    return {
      allowed: false,
      httpStatus: 409,
      code: 'CUSTODY_MISMATCH',
      message: `Custody must be Held before resolving delivery failure (current custodyStatus="${assignment.custodyStatus}").`,
    };
  }
  return { allowed: true };
}
