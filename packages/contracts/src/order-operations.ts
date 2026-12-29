import { z } from 'zod';
import { OrderDetailDtoSchema, OrderSummaryDtoSchema } from './checkout.js';
import { computePayloadHash } from './concurrency.js';
import {
  AssignmentStatusSchema,
  CustodyStatusSchema,
  OrderStatusSchema,
  PaymentStatusSchema,
} from './enums.js';
import { PaymentViewDtoSchema, RefundViewDtoSchema } from './payments.js';
import {
  IsoCalendarDateSchema,
  IsoDateSchema,
  MinorUnitsSchema,
  ObjectIdSchema,
  PhoneE164Schema,
  VersionSchema,
  hasForbiddenOperatorKey,
  trimmedStringSchema,
} from './primitives.js';

export const STAGE_09_ERROR_CODES = [
  'INVALID_TRANSITION',
  'CANCELLATION_NOT_ALLOWED',
  'CUSTODY_HELD',
  'RESERVATION_EXPIRED',
  'FILTER_INVALID',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'IDEMPOTENCY_KEY_REQUIRED',
] as const;
export type Stage09ErrorCode = (typeof STAGE_09_ERROR_CODES)[number];

// ---------------------------------------------------------------------------
// Admin Allowed Actions & Projected DTOs (API-041, API-042, CommandResult)
// ---------------------------------------------------------------------------

export const AdminOrderAllowedActionsDtoSchema = z.strictObject({
  canConfirm: z.boolean(),
  canPrepare: z.boolean(),
  canReady: z.boolean(),
  canCancel: z.boolean(),
});
export type AdminOrderAllowedActionsDto = z.infer<typeof AdminOrderAllowedActionsDtoSchema>;

export const AdminOrderSummaryDtoSchema = OrderSummaryDtoSchema.extend({
  customerId: ObjectIdSchema,
  customerName: trimmedStringSchema(1, 80, 'Customer name'),
  customerEmail: trimmedStringSchema(3, 254, 'Customer email').nullable(),
  contactPhone: PhoneE164Schema,
  deliveryCity: trimmedStringSchema(1, 80, 'Delivery city'),
  courierId: ObjectIdSchema.nullable(),
  courierName: trimmedStringSchema(1, 80, 'Courier name').nullable(),
  allowedActions: AdminOrderAllowedActionsDtoSchema,
});
export type AdminOrderSummaryDto = z.infer<typeof AdminOrderSummaryDtoSchema>;

/**
 * Stage 11 dispatch compatibility shape for `API-042` (`assignments: Assignment[]`)
 * and `CommandResult.assignment?`. Stage 09 always yields `assignments: []`.
 */
export const AssignmentSummaryDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  orderId: ObjectIdSchema,
  status: AssignmentStatusSchema,
  custodyStatus: CustodyStatusSchema,
  courierId: ObjectIdSchema.nullable(),
  courierName: trimmedStringSchema(1, 80, 'Courier name').nullable(),
  courierPayoutMinor: MinorUnitsSchema,
  assignedAt: IsoDateSchema.nullable(),
  expiresAt: IsoDateSchema.nullable(),
  completedAt: IsoDateSchema.nullable(),
  version: VersionSchema,
});
export type AssignmentSummaryDto = z.infer<typeof AssignmentSummaryDtoSchema>;

export const AdminOrderDetailBundleDtoSchema = z.strictObject({
  order: OrderDetailDtoSchema,
  assignments: z.array(AssignmentSummaryDtoSchema),
  payments: z.array(PaymentViewDtoSchema),
  refunds: z.array(RefundViewDtoSchema),
  allowedActions: AdminOrderAllowedActionsDtoSchema,
});
export type AdminOrderDetailBundleDto = z.infer<typeof AdminOrderDetailBundleDtoSchema>;

export const OrderCommandResultDtoSchema = z.strictObject({
  order: OrderSummaryDtoSchema,
  assignment: AssignmentSummaryDtoSchema.optional(),
  refund: RefundViewDtoSchema.optional(),
});
export type OrderCommandResultDto = z.infer<typeof OrderCommandResultDtoSchema>;

// ---------------------------------------------------------------------------
// API-041 GET /api/admin/orders
// ---------------------------------------------------------------------------

export const AdminOrdersQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: trimmedStringSchema(1, 100, 'Search query').optional(),
  customerId: ObjectIdSchema.optional(),
  courierId: ObjectIdSchema.optional(),
  orderStatus: OrderStatusSchema.optional(),
  paymentStatus: PaymentStatusSchema.optional(),
  from: IsoCalendarDateSchema.optional(),
  to: IsoCalendarDateSchema.optional(),
});
export type AdminOrdersQuery = z.infer<typeof AdminOrdersQuerySchema>;

// ---------------------------------------------------------------------------
// API-037, API-043, API-044, API-045, API-048 Command Payloads
// ---------------------------------------------------------------------------

export const CustomerOrderCancelInputSchema = z
  .strictObject({
    reason: trimmedStringSchema(1, 300, 'Cancellation reason').optional(),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type CustomerOrderCancelInput = z.infer<typeof CustomerOrderCancelInputSchema>;

export const AdminOrderVersionActionInputSchema = z
  .strictObject({
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type AdminOrderConfirmInput = z.infer<typeof AdminOrderVersionActionInputSchema>;
export type AdminOrderPrepareInput = z.infer<typeof AdminOrderVersionActionInputSchema>;
export type AdminOrderReadyInput = z.infer<typeof AdminOrderVersionActionInputSchema>;

export const AdminOrderCancelInputSchema = z
  .strictObject({
    reason: trimmedStringSchema(3, 300, 'Cancellation reason'),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type AdminOrderCancelInput = z.infer<typeof AdminOrderCancelInputSchema>;

// ---------------------------------------------------------------------------
// Canonical Request Payload Hashing for K,V Order Commands
// ---------------------------------------------------------------------------

export type OrderOperationCommandName =
  'customer.cancel' | 'admin.confirm' | 'admin.prepare' | 'admin.ready' | 'admin.cancel';

export async function computeOrderCommandPayloadHash(
  command: OrderOperationCommandName,
  orderId: string,
  input: {
    expectedVersion: number;
    reason?: string;
  },
): Promise<string> {
  return computePayloadHash({
    command,
    orderId: orderId.trim(),
    expectedVersion: input.expectedVersion,
    ...(input.reason !== undefined ? { reason: input.reason.trim() } : {}),
  });
}
