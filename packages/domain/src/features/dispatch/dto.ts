import {
  AdminDispatchEntryDtoSchema,
  AssignmentDetailDtoSchema,
  AssignmentSummaryDtoSchema,
  DeliveryOfferDtoSchema,
  serializeNullableUtcDate,
  serializeObjectId,
  serializeUtcDate,
  type AdminDispatchAllowedActionsDto,
  type AdminDispatchEntryDto,
  type AssignmentDetailDto,
  type AssignmentSummaryDto,
  type DeliveryOfferDto,
} from '@quickcart/contracts';
import type { DeliveryAssignmentRecord, OrderRecord } from '@quickcart/persistence';
import { toAdminOrderSummaryDto } from '../orders/dto.js';

/**
 * Formats strictly coarse neighborhood/city info for courier offers (`API-052`)
 * and dispatch queue summaries. Never includes street lines, landmarks, coordinates, or phone.
 */
export function formatCoarseArea(order: Pick<OrderRecord, 'deliveryAddress'>): string {
  const city = order.deliveryAddress.city.trim();
  const state = order.deliveryAddress.state.trim();
  const combined = state ? `${city}, ${state}` : city;
  return combined.slice(0, 160);
}

export function computeOrderItemCount(order: Pick<OrderRecord, 'items'>): number {
  let count = 0;
  for (const item of order.items) {
    count += item.quantity;
  }
  return Math.max(1, count);
}

export function toAssignmentSummaryDto(
  assignment: DeliveryAssignmentRecord,
  courierName: string | null = null,
): AssignmentSummaryDto {
  return AssignmentSummaryDtoSchema.parse({
    id: serializeObjectId(assignment._id),
    orderId: serializeObjectId(assignment.orderId),
    status: assignment.status,
    custodyStatus: assignment.custodyStatus,
    courierId: assignment.assignedTo ? serializeObjectId(assignment.assignedTo) : null,
    courierName,
    courierPayoutMinor: assignment.payoutMinor,
    assignedAt: serializeNullableUtcDate(assignment.acceptedAt ?? null),
    expiresAt: serializeNullableUtcDate(assignment.expiresAt ?? null),
    completedAt: serializeNullableUtcDate(assignment.completedAt ?? null),
    version: assignment.version,
  });
}

export function toAssignmentDetailDto(
  assignment: DeliveryAssignmentRecord,
  courierName: string | null = null,
): AssignmentDetailDto {
  return AssignmentDetailDtoSchema.parse({
    ...toAssignmentSummaryDto(assignment, courierName),
    attemptNumber: assignment.attemptNumber,
    isActive: assignment.isActive,
    dispatchedBy: serializeObjectId(assignment.dispatchedBy),
    currency: assignment.currency,
    broadcastedAt: serializeNullableUtcDate(assignment.broadcastedAt ?? null),
    acceptedAt: serializeNullableUtcDate(assignment.acceptedAt ?? null),
    pickedUpAt: serializeNullableUtcDate(assignment.pickedUpAt ?? null),
    startedAt: serializeNullableUtcDate(assignment.startedAt ?? null),
    expiredAt: serializeNullableUtcDate(assignment.expiredAt ?? null),
    cancelledAt: serializeNullableUtcDate(assignment.cancelledAt ?? null),
    failedAt: serializeNullableUtcDate(assignment.failedAt ?? null),
    failureReasonType: assignment.failureReasonType ?? null,
    failureReason: assignment.failureReason ?? null,
    cancellationReason: assignment.cancellationReason ?? null,
    returnResolution: assignment.returnResolution
      ? {
          decision: assignment.returnResolution.decision,
          items: assignment.returnResolution.items.map((item) => ({
            productId: serializeObjectId(item.productId),
            returnedSellableQty: item.returnedSellableQty,
            damagedQty: item.damagedQty,
            missingQty: item.missingQty,
          })),
          reason: assignment.returnResolution.reason,
          resolvedBy: serializeObjectId(assignment.returnResolution.resolvedBy),
          resolvedAt: serializeUtcDate(assignment.returnResolution.resolvedAt),
        }
      : null,
    createdAt: serializeUtcDate(assignment.createdAt),
    updatedAt: serializeUtcDate(assignment.updatedAt),
  });
}

export function toDeliveryOfferDto(
  assignment: DeliveryAssignmentRecord,
  order: Pick<OrderRecord, '_id' | 'orderNumber' | 'deliveryAddress' | 'items'>,
): DeliveryOfferDto {
  return DeliveryOfferDtoSchema.parse({
    id: serializeObjectId(assignment._id),
    orderId: serializeObjectId(assignment.orderId),
    orderNumber: order.orderNumber,
    attemptNumber: assignment.attemptNumber,
    coarseArea: formatCoarseArea(order),
    itemCount: computeOrderItemCount(order),
    payoutMinor: assignment.payoutMinor,
    currency: assignment.currency,
    expiresAt: serializeUtcDate(assignment.expiresAt),
    version: assignment.version,
  });
}

export function deriveDispatchAllowedActions(
  order: Pick<OrderRecord, 'orderStatus' | 'currentAssignmentId'>,
  assignment: Pick<
    DeliveryAssignmentRecord,
    '_id' | 'status' | 'isActive' | 'custodyStatus'
  > | null,
): AdminDispatchAllowedActionsDto {
  const canDispatch =
    order.orderStatus === 'ReadyForPickup' && !order.currentAssignmentId && assignment === null;

  const canRevoke =
    assignment !== null &&
    assignment.isActive &&
    (assignment.status === 'Open' || assignment.status === 'Assigned') &&
    assignment.custodyStatus === 'None' &&
    Boolean(order.currentAssignmentId) &&
    order.currentAssignmentId!.toString() === assignment._id.toString() &&
    (order.orderStatus === 'ReadyForPickup' || order.orderStatus === 'Assigned');

  return {
    canDispatch,
    canRevoke,
  };
}

export function toAdminDispatchEntryDto(params: {
  order: OrderRecord;
  assignment: DeliveryAssignmentRecord | null;
  customerEmail?: string | null;
  courierName?: string | null;
}): AdminDispatchEntryDto {
  const summary = toAdminOrderSummaryDto(params.order, {
    customerEmail: params.customerEmail ?? null,
    courierName: params.courierName ?? null,
  });

  const assignmentDto = params.assignment
    ? toAssignmentDetailDto(params.assignment, params.courierName ?? null)
    : null;

  return AdminDispatchEntryDtoSchema.parse({
    order: {
      ...summary,
      itemCount: computeOrderItemCount(params.order),
      coarseArea: formatCoarseArea(params.order),
    },
    assignment: assignmentDto,
    allowedActions: deriveDispatchAllowedActions(params.order, params.assignment),
  });
}
