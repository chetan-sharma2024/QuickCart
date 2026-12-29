import { z } from 'zod';
import { OrderDetailDtoSchema } from './checkout.js';
import { computePayloadHash } from './concurrency.js';
import {
  AssignmentStatusSchema,
  CustodyStatusSchema,
  FailureReasonTypeSchema,
  OrderStatusSchema,
  PaymentMethodSchema,
  PaymentStatusSchema,
} from './enums.js';
import { AdminOrderSummaryDtoSchema, AssignmentSummaryDtoSchema } from './order-operations.js';
import { CurrencyCodeSchema } from './persistence.js';
import {
  GeoPointSchema,
  IsoDateSchema,
  MinorUnitsSchema,
  ObjectIdSchema,
  VersionSchema,
  hasForbiddenOperatorKey,
  trimmedStringSchema,
} from './primitives.js';

export const STAGE_11_ERROR_CODES = [
  'ACTIVE_ASSIGNMENT_EXISTS',
  'ACTIVE_TRIP',
  'ASSIGNMENT_NOT_FOUND',
  'ASSIGNMENT_REVOKED',
  'ASSIGNMENT_TAKEN',
  'COURIER_BUSY',
  'COURIER_INELIGIBLE',
  'CUSTODY_HELD',
  'FILTER_INVALID',
  'IDEMPOTENCY_CONFLICT',
  'IDEMPOTENCY_KEY_REQUIRED',
  'INVALID_TRANSITION',
  'OFFER_CLOSED',
  'OFFER_EXPIRED',
  'VERSION_CONFLICT',
] as const;
export type Stage11ErrorCode = (typeof STAGE_11_ERROR_CODES)[number];

export const STAGE_12_ERROR_CODES = [
  'CUSTODY_MISMATCH',
  'REPLACEMENT_STOCK_UNAVAILABLE',
  'TRACKING_NOT_ACTIVE',
  'STALE_LOCATION',
  'STREAM_EPOCH_INVALID',
] as const;
export type Stage12ErrorCode = (typeof STAGE_12_ERROR_CODES)[number];

export const STAGE_14_ERROR_CODES = [
  'OTP_NOT_AVAILABLE',
  'OTP_EXPIRED',
  'OTP_ROTATED',
  'OTP_COOLDOWN',
  'OTP_INVALID',
  'OTP_ATTEMPTS_LIMITED',
  'COD_CONFIRMATION_REQUIRED',
] as const;
export type Stage14ErrorCode = (typeof STAGE_14_ERROR_CODES)[number];

export const ADMIN_DISPATCH_QUEUES = ['ready', 'open', 'assigned', 'active', 'failed'] as const;
export const AdminDispatchQueueSchema = z.enum(ADMIN_DISPATCH_QUEUES);
export type AdminDispatchQueue = z.infer<typeof AdminDispatchQueueSchema>;

// ---------------------------------------------------------------------------
// DeliveryAssignment Detail DTO & Non-PII Courier Offer DTO
// ---------------------------------------------------------------------------

export const ADMIN_RESOLVE_FAILURE_DECISIONS = ['Retry', 'Cancel'] as const;
export const AdminResolveFailureDecisionSchema = z.enum(ADMIN_RESOLVE_FAILURE_DECISIONS);
export type AdminResolveFailureDecision = z.infer<typeof AdminResolveFailureDecisionSchema>;

export const AssignmentReturnResolutionItemDtoSchema = z.strictObject({
  productId: ObjectIdSchema,
  returnedSellableQty: z.number().int().min(0),
  damagedQty: z.number().int().min(0),
  missingQty: z.number().int().min(0),
});
export type AssignmentReturnResolutionItemDto = z.infer<
  typeof AssignmentReturnResolutionItemDtoSchema
>;

export const AssignmentReturnResolutionDtoSchema = z.strictObject({
  decision: AdminResolveFailureDecisionSchema,
  items: z.array(AssignmentReturnResolutionItemDtoSchema).min(1),
  reason: trimmedStringSchema(3, 300, 'Custody resolution reason'),
  resolvedBy: ObjectIdSchema,
  resolvedAt: IsoDateSchema,
});
export type AssignmentReturnResolutionDto = z.infer<typeof AssignmentReturnResolutionDtoSchema>;

export const AssignmentDetailDtoSchema = AssignmentSummaryDtoSchema.extend({
  attemptNumber: z.number().int().min(1),
  isActive: z.boolean(),
  dispatchedBy: ObjectIdSchema,
  currency: CurrencyCodeSchema,
  broadcastedAt: IsoDateSchema.nullable(),
  acceptedAt: IsoDateSchema.nullable(),
  pickedUpAt: IsoDateSchema.nullable(),
  startedAt: IsoDateSchema.nullable(),
  expiredAt: IsoDateSchema.nullable(),
  cancelledAt: IsoDateSchema.nullable(),
  failedAt: IsoDateSchema.nullable(),
  failureReasonType: FailureReasonTypeSchema.nullable().optional(),
  failureReason: trimmedStringSchema(1, 500, 'Failure reason').nullable(),
  cancellationReason: trimmedStringSchema(1, 500, 'Cancellation reason').nullable(),
  returnResolution: AssignmentReturnResolutionDtoSchema.nullable().optional(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type AssignmentDetailDto = z.infer<typeof AssignmentDetailDtoSchema>;

/**
 * Strictly non-PII offer projection returned to eligible couriers on `API-052`
 * (`GET /api/delivery/assignments`) and `new-delivery-request` broadcasts.
 * Never includes customer street address, coordinates, contact phone, or OTP.
 */
export const DeliveryOfferDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  orderId: ObjectIdSchema,
  orderNumber: trimmedStringSchema(4, 32, 'Order number'),
  attemptNumber: z.number().int().min(1),
  coarseArea: trimmedStringSchema(2, 160, 'Coarse delivery area'),
  itemCount: z.number().int().min(1),
  payoutMinor: MinorUnitsSchema,
  currency: CurrencyCodeSchema,
  expiresAt: IsoDateSchema,
  version: VersionSchema,
});
export type DeliveryOfferDto = z.infer<typeof DeliveryOfferDtoSchema>;

// ---------------------------------------------------------------------------
// API-050 GET /api/admin/dispatch
// ---------------------------------------------------------------------------

export const AdminDispatchAllowedActionsDtoSchema = z.strictObject({
  canDispatch: z.boolean(),
  canRevoke: z.boolean(),
});
export type AdminDispatchAllowedActionsDto = z.infer<typeof AdminDispatchAllowedActionsDtoSchema>;

export const AdminDispatchOrderRowSchema = AdminOrderSummaryDtoSchema.extend({
  itemCount: z.number().int().min(1),
  coarseArea: trimmedStringSchema(2, 160, 'Coarse delivery area'),
  paymentMethod: PaymentMethodSchema,
  paymentStatus: PaymentStatusSchema,
  orderStatus: OrderStatusSchema,
});
export type AdminDispatchOrderRow = z.infer<typeof AdminDispatchOrderRowSchema>;

export const AdminDispatchEntryDtoSchema = z.strictObject({
  order: AdminDispatchOrderRowSchema,
  assignment: AssignmentDetailDtoSchema.nullable(),
  allowedActions: AdminDispatchAllowedActionsDtoSchema,
});
export type AdminDispatchEntryDto = z.infer<typeof AdminDispatchEntryDtoSchema>;

export const AdminDispatchQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  queue: AdminDispatchQueueSchema.optional(),
  status: AssignmentStatusSchema.optional(),
  courierId: ObjectIdSchema.optional(),
  orderId: ObjectIdSchema.optional(),
  custodyStatus: CustodyStatusSchema.optional(),
});
export type AdminDispatchQuery = z.infer<typeof AdminDispatchQuerySchema>;

// ---------------------------------------------------------------------------
// API-046 & API-047 Admin Dispatch & Revoke Commands
// ---------------------------------------------------------------------------

export const AdminDispatchOrderInputSchema = z
  .strictObject({
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type AdminDispatchOrderInput = z.infer<typeof AdminDispatchOrderInputSchema>;

export const AdminRevokeAssignmentInputSchema = z
  .strictObject({
    assignmentId: ObjectIdSchema,
    reason: trimmedStringSchema(3, 300, 'Revocation reason'),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type AdminRevokeAssignmentInput = z.infer<typeof AdminRevokeAssignmentInputSchema>;

// ---------------------------------------------------------------------------
// API-051, API-052, API-053, API-054, API-055 Courier Dispatch Endpoints
// ---------------------------------------------------------------------------

export const CourierAvailabilityPatchInputSchema = z
  .strictObject({
    isAvailable: z.boolean(),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type CourierAvailabilityPatchInput = z.infer<typeof CourierAvailabilityPatchInputSchema>;

export const CourierAvailabilityDtoSchema = z.strictObject({
  isAvailable: z.boolean(),
  isOnline: z.boolean(),
  eligibleToClaim: z.boolean(),
  activeOrderId: ObjectIdSchema.nullable(),
  activeAssignmentId: ObjectIdSchema.nullable(),
  lastSeenAt: IsoDateSchema.nullable(),
  version: VersionSchema,
});
export type CourierAvailabilityDto = z.infer<typeof CourierAvailabilityDtoSchema>;

export const CourierOffersQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type CourierOffersQuery = z.infer<typeof CourierOffersQuerySchema>;

export const CourierActiveOrderDtoSchema = z.strictObject({
  order: OrderDetailDtoSchema.nullable(),
  assignment: AssignmentDetailDtoSchema.nullable(),
  custodyResolutionPending: z.boolean(),
});
export type CourierActiveOrderDto = z.infer<typeof CourierActiveOrderDtoSchema>;

export const CourierDeclineResultDtoSchema = z.strictObject({
  declined: z.literal(true),
  assignmentId: ObjectIdSchema,
});
export type CourierDeclineResultDto = z.infer<typeof CourierDeclineResultDtoSchema>;

export const CourierClaimInputSchema = z
  .strictObject({
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type CourierClaimInput = z.infer<typeof CourierClaimInputSchema>;

export const CourierClaimResultDtoSchema = z.strictObject({
  order: OrderDetailDtoSchema,
  assignment: AssignmentDetailDtoSchema,
});
export type CourierClaimResultDto = z.infer<typeof CourierClaimResultDtoSchema>;

// ---------------------------------------------------------------------------
// API-056, API-057, API-058, API-049, API-060 Stage 12 Trip, Failure & Tracking Contracts
// ---------------------------------------------------------------------------

export const CourierPickupInputSchema = z
  .strictObject({
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type CourierPickupInput = z.infer<typeof CourierPickupInputSchema>;

export const CourierStartTripInputSchema = z
  .strictObject({
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type CourierStartTripInput = z.infer<typeof CourierStartTripInputSchema>;

export const CourierFailDeliveryInputSchema = z
  .strictObject({
    reasonType: FailureReasonTypeSchema,
    notes: z.string().trim().max(500, 'Failure notes cannot exceed 500 characters').optional(),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  })
  .superRefine((val, ctx) => {
    const trimmedNotes = val.notes?.trim() ?? '';
    if (val.reasonType === 'Other' && trimmedNotes.length < 3) {
      ctx.addIssue({
        code: 'custom',
        path: ['notes'],
        message: 'Failure notes (at least 3 characters) are required when reasonType is "Other".',
      });
    }
  });
export type CourierFailDeliveryInput = z.infer<typeof CourierFailDeliveryInputSchema>;

export const ResolveFailureItemInputSchema = z
  .strictObject({
    productId: ObjectIdSchema,
    returnedSellableQty: z.number().int().min(0),
    damagedQty: z.number().int().min(0),
    missingQty: z.number().int().min(0),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Item contains disallowed operator keys',
  });
export type ResolveFailureItemInput = z.infer<typeof ResolveFailureItemInputSchema>;

export const AdminResolveFailureInputSchema = z
  .strictObject({
    assignmentId: ObjectIdSchema,
    decision: AdminResolveFailureDecisionSchema,
    items: z
      .array(ResolveFailureItemInputSchema)
      .min(1, 'At least one item custody resolution entry is required')
      .max(100)
      .refine((items) => {
        const ids = new Set(items.map((item) => item.productId));
        return ids.size === items.length;
      }, 'Duplicate productId entries are not allowed in custody resolution'),
    reason: trimmedStringSchema(3, 300, 'Custody resolution reason'),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type AdminResolveFailureInput = z.infer<typeof AdminResolveFailureInputSchema>;

export const TRACKING_CONNECTION_STATES = ['active', 'stale', 'inactive', 'ended'] as const;
export const TrackingConnectionStateSchema = z.enum(TRACKING_CONNECTION_STATES);
export type TrackingConnectionState = z.infer<typeof TrackingConnectionStateSchema>;

export const TrackingLatestLocationDtoSchema = z.strictObject({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyMeters: z.number().min(0).max(5000),
  capturedAt: IsoDateSchema,
  acceptedAt: IsoDateSchema,
  sequence: z.number().int().min(1),
});
export type TrackingLatestLocationDto = z.infer<typeof TrackingLatestLocationDtoSchema>;

export const TrackingDtoSchema = z.strictObject({
  orderId: ObjectIdSchema,
  orderNumber: trimmedStringSchema(4, 32, 'Order number'),
  assignmentId: ObjectIdSchema.nullable(),
  orderStatus: OrderStatusSchema,
  orderVersion: VersionSchema,
  connectionState: TrackingConnectionStateSchema,
  latestLocation: TrackingLatestLocationDtoSchema.nullable(),
  destination: GeoPointSchema.optional(),
  stale: z.boolean(),
  staleAfterSeconds: z.number().int().min(5),
  updatedAt: IsoDateSchema,
});
export type TrackingDto = z.infer<typeof TrackingDtoSchema>;

// ---------------------------------------------------------------------------
// API-061, API-062, API-059 Stage 14 OTP & Delivery Completion Contracts
// ---------------------------------------------------------------------------

export const DeliveryOtpCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Delivery OTP must be a 6-digit numeric code');

export const CustomerOtpDtoSchema = z.strictObject({
  code: DeliveryOtpCodeSchema,
  codeVersion: z.number().int().min(1),
  expiresAt: IsoDateSchema,
  canRegenerate: z.boolean(),
  retryAfterSeconds: z.number().int().min(0).optional(),
});
export type CustomerOtpDto = z.infer<typeof CustomerOtpDtoSchema>;

export const RegenerateOtpInputSchema = z
  .strictObject({
    expectedCodeVersion: z.number().int().min(1).optional(),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type RegenerateOtpInput = z.infer<typeof RegenerateOtpInputSchema>;

export const RegenerateOtpResultDtoSchema = z.strictObject({
  codeVersion: z.number().int().min(1),
  expiresAt: IsoDateSchema,
  retryAfterSeconds: z.number().int().min(0),
});
export type RegenerateOtpResultDto = z.infer<typeof RegenerateOtpResultDtoSchema>;

export const VerifyDeliveryOtpInputSchema = z
  .strictObject({
    code: DeliveryOtpCodeSchema,
    expectedVersion: VersionSchema,
    codeVersion: z.number().int().min(1).optional(),
    codCollected: z.boolean().optional(),
    collectedAmountMinor: MinorUnitsSchema.optional(),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type VerifyDeliveryOtpInput = z.infer<typeof VerifyDeliveryOtpInputSchema>;

// ---------------------------------------------------------------------------
// Canonical Request Payload Hashing for Stage 11–14 Idempotent Commands
// ---------------------------------------------------------------------------

export type DispatchCommandName =
  | 'admin.dispatch'
  | 'admin.revoke'
  | 'courier.claim'
  | 'courier.pickup'
  | 'courier.start'
  | 'courier.fail'
  | 'courier.verify_otp'
  | 'customer.otp_regenerate'
  | 'admin.resolve_failure';

export async function computeDispatchCommandPayloadHash(
  command: DispatchCommandName,
  targetId: string,
  input: {
    expectedVersion: number;
    assignmentId?: string;
    reason?: string;
    reasonType?: string;
    notes?: string;
    decision?: string;
    codeVersion?: number;
    codCollected?: boolean;
    collectedAmountMinor?: number;
    items?: ReadonlyArray<{
      productId: string;
      returnedSellableQty: number;
      damagedQty: number;
      missingQty: number;
    }>;
  },
): Promise<string> {
  return computePayloadHash({
    command,
    targetId: targetId.trim(),
    expectedVersion: input.expectedVersion,
    ...(input.assignmentId !== undefined ? { assignmentId: input.assignmentId.trim() } : {}),
    ...(input.reason !== undefined ? { reason: input.reason.trim() } : {}),
    ...(input.reasonType !== undefined ? { reasonType: input.reasonType } : {}),
    ...(input.notes !== undefined ? { notes: input.notes.trim() } : {}),
    ...(input.decision !== undefined ? { decision: input.decision } : {}),
    ...(input.codeVersion !== undefined ? { codeVersion: input.codeVersion } : {}),
    ...(input.codCollected !== undefined ? { codCollected: input.codCollected } : {}),
    ...(input.collectedAmountMinor !== undefined
      ? { collectedAmountMinor: input.collectedAmountMinor }
      : {}),
    ...(input.items !== undefined
      ? {
          items: [...input.items]
            .sort((a, b) => a.productId.localeCompare(b.productId))
            .map((item) => ({
              productId: item.productId,
              returnedSellableQty: item.returnedSellableQty,
              damagedQty: item.damagedQty,
              missingQty: item.missingQty,
            })),
        }
      : {}),
  });
}
