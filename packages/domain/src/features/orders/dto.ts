import {
  AdminOrderDetailBundleDtoSchema,
  AdminOrderSummaryDtoSchema,
  OrderCommandResultDtoSchema,
  serializeNullableUtcDate,
  serializeObjectId,
  serializeUtcDate,
  type AdminOrderDetailBundleDto,
  type AdminOrderSummaryDto,
  type AssignmentSummaryDto,
  type OrderCommandResultDto,
} from '@quickcart/contracts';
import type {
  InventoryReservationRecord,
  OrderRecord,
  OrderStatusHistoryRecord,
  PaymentAttemptRecord,
  RefundRecord,
} from '@quickcart/persistence';
import { toOrderDetailDto, toOrderSummaryDto } from '../checkout/dto.js';
import { toPaymentViewDto, toRefundViewDto } from '../payments/dto.js';
import { deriveAdminAllowedActions } from './rules.js';

export function toAdminOrderSummaryDto(
  order: OrderRecord,
  options: {
    customerEmail?: string | null;
    courierName?: string | null;
  } = {},
): AdminOrderSummaryDto {
  const base = toOrderSummaryDto(order);

  return AdminOrderSummaryDtoSchema.parse({
    ...base,
    customerId: serializeObjectId(order.customerId),
    customerName: order.customerName,
    customerEmail: options.customerEmail ?? null,
    contactPhone: order.contactPhone,
    deliveryCity: order.deliveryAddress.city,
    courierId: order.deliveryPartnerId ? serializeObjectId(order.deliveryPartnerId) : null,
    courierName: options.courierName ?? null,
    confirmedAt: serializeNullableUtcDate(order.confirmedAt ?? null),
    preparingAt: serializeNullableUtcDate(order.preparingAt ?? null),
    readyForPickupAt: serializeNullableUtcDate(order.readyForPickupAt ?? null),
    cancelledAt: serializeNullableUtcDate(order.cancelledAt ?? null),
    createdAt: serializeUtcDate(order.createdAt),
    updatedAt: serializeUtcDate(order.updatedAt),
    allowedActions: deriveAdminAllowedActions(order),
  });
}

export function toAdminOrderDetailBundleDto(params: {
  order: OrderRecord;
  reservation: InventoryReservationRecord;
  paymentAttempt: PaymentAttemptRecord;
  timeline: readonly OrderStatusHistoryRecord[];
  payments: readonly PaymentAttemptRecord[];
  refunds: readonly RefundRecord[];
  assignments?: readonly AssignmentSummaryDto[];
  courierName?: string | null;
  now?: Date;
}): AdminOrderDetailBundleDto {
  const orderDto = toOrderDetailDto(
    params.order,
    params.reservation,
    params.paymentAttempt,
    params.timeline,
    {
      courierName: params.courierName ?? null,
      includeCheckoutUrl: false,
    },
  );

  return AdminOrderDetailBundleDtoSchema.parse({
    order: orderDto,
    assignments: [...(params.assignments ?? [])],
    payments: params.payments.map((attempt) =>
      toPaymentViewDto(attempt, {
        includeCheckoutUrl: false,
        orderNumber: params.order.orderNumber,
        orderReservationExpiresAt: params.order.reservationExpiresAt,
        ...(params.now ? { now: params.now } : {}),
      }),
    ),
    refunds: params.refunds.map((refund) =>
      toRefundViewDto(refund, {
        orderNumber: params.order.orderNumber,
      }),
    ),
    allowedActions: deriveAdminAllowedActions(params.order),
  });
}

export function toOrderCommandResultDto(params: {
  order: OrderRecord;
  assignment?: AssignmentSummaryDto;
  refund?: RefundRecord | null;
}): OrderCommandResultDto {
  return OrderCommandResultDtoSchema.parse({
    order: toOrderSummaryDto(params.order),
    ...(params.assignment ? { assignment: params.assignment } : {}),
    ...(params.refund
      ? { refund: toRefundViewDto(params.refund, { orderNumber: params.order.orderNumber }) }
      : {}),
  });
}
