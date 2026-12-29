import { z } from 'zod';
import { PaymentMethodSchema, PaymentStatusSchema } from './enums.js';
import { CurrencyCodeSchema } from './persistence.js';
import {
  IsoDateSchema,
  MinorUnitsSchema,
  ObjectIdSchema,
  PositiveMinorUnitsSchema,
  VersionSchema,
  hasForbiddenOperatorKey,
  trimmedStringSchema,
} from './primitives.js';

export const REFUND_REQUEST_REASONS = [
  'DAMAGED_ITEM',
  'WRONG_ITEM',
  'MISSING_ITEM',
  'QUALITY_ISSUE',
  'OTHER',
] as const;
export const RefundRequestReasonSchema = z.enum(REFUND_REQUEST_REASONS);
export type RefundRequestReason = z.infer<typeof RefundRequestReasonSchema>;

export const REFUND_REQUEST_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'REFUNDED'] as const;
export const RefundRequestStatusSchema = z.enum(REFUND_REQUEST_STATUSES);
export type RefundRequestStatus = z.infer<typeof RefundRequestStatusSchema>;

export const REFUND_REQUEST_WINDOW_DAYS = 7;
export const REFUND_REQUEST_MAX_EVIDENCE_IMAGES = 3;

export const REFUND_REQUEST_ERROR_CODES = [
  'REFUND_REQUEST_NOT_FOUND',
  'REFUND_REQUEST_DUPLICATE_OPEN',
  'REFUND_REQUEST_NOT_ELIGIBLE',
  'REFUND_REQUEST_INVALID_ITEMS',
  'REFUND_REQUEST_AMOUNT_EXCEEDS_PAID',
  'REFUND_REQUEST_INVALID_TRANSITION',
  'REFUND_REQUEST_ALREADY_REFUNDED',
  'REFUND_REQUEST_NOTE_REQUIRED',
] as const;
export type RefundRequestErrorCode = (typeof REFUND_REQUEST_ERROR_CODES)[number];

export const REFUND_REQUEST_REASON_LABELS: Readonly<Record<RefundRequestReason, string>> = {
  DAMAGED_ITEM: 'Damaged Item',
  WRONG_ITEM: 'Wrong Item',
  MISSING_ITEM: 'Missing Item',
  QUALITY_ISSUE: 'Quality Issue',
  OTHER: 'Other',
};

export const REFUND_REQUEST_STATUS_LABELS: Readonly<Record<RefundRequestStatus, string>> = {
  PENDING: 'Pending Review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  REFUNDED: 'Refunded',
};

export const RefundEvidenceImageDtoSchema = z.strictObject({
  imageUrl: z
    .string()
    .trim()
    .min(12)
    .max(1024)
    .refine((val) => val.startsWith('https://'), 'Must be HTTPS'),
  imagePublicId: z.string().trim().min(2).max(256),
});
export type RefundEvidenceImageDto = z.infer<typeof RefundEvidenceImageDtoSchema>;

export const RefundRequestItemInputSchema = z.strictObject({
  productId: ObjectIdSchema,
  quantity: z.number().int().min(1).max(99),
});
export type RefundRequestItemInput = z.infer<typeof RefundRequestItemInputSchema>;

export const RefundRequestItemSnapshotDtoSchema = z.strictObject({
  productId: ObjectIdSchema,
  title: trimmedStringSchema(1, 200, 'Item title'),
  quantity: z.number().int().min(1).max(99),
  priceSnapshotMinor: MinorUnitsSchema,
  lineTotalMinor: MinorUnitsSchema,
});
export type RefundRequestItemSnapshotDto = z.infer<typeof RefundRequestItemSnapshotDtoSchema>;

export const CreateRefundRequestInputSchema = z
  .strictObject({
    isFullOrder: z.boolean().default(false),
    items: z.array(RefundRequestItemInputSchema).max(50).default([]),
    reason: RefundRequestReasonSchema,
    note: trimmedStringSchema(10, 1000, 'Issue description'),
    uploadRefs: z
      .array(z.string().trim().min(20).max(4096))
      .max(REFUND_REQUEST_MAX_EVIDENCE_IMAGES, {
        message: `You can upload at most ${REFUND_REQUEST_MAX_EVIDENCE_IMAGES} evidence images.`,
      })
      .default([]),
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  })
  .superRefine((val, ctx) => {
    if (!val.isFullOrder && val.items.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items'],
        message: 'Select at least one affected item or choose Full Order refund.',
      });
    }
    const seen = new Set<string>();
    for (const item of val.items) {
      if (seen.has(item.productId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['items'],
          message: 'Duplicate item entries are not allowed.',
        });
        break;
      }
      seen.add(item.productId);
    }
  });
export type CreateRefundRequestInput = z.infer<typeof CreateRefundRequestInputSchema>;

export const ApproveRefundRequestInputSchema = z
  .strictObject({
    markRefunded: z.boolean().default(true),
    approvedAmountMinor: PositiveMinorUnitsSchema.optional(),
    adminNote: trimmedStringSchema(1, 1000, 'Admin note').optional(),
    paymentRefundRef: trimmedStringSchema(2, 160, 'Refund reference').optional(),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type ApproveRefundRequestInput = z.infer<typeof ApproveRefundRequestInputSchema>;

export const RejectRefundRequestInputSchema = z
  .strictObject({
    adminNote: trimmedStringSchema(5, 1000, 'Rejection reason'),
    expectedVersion: VersionSchema,
  })
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Request contains disallowed operator keys',
  });
export type RejectRefundRequestInput = z.infer<typeof RejectRefundRequestInputSchema>;

export const RefundRequestOrderSnapshotDtoSchema = z.strictObject({
  paymentMethod: PaymentMethodSchema,
  paymentStatus: PaymentStatusSchema,
  orderTotalMinor: MinorUnitsSchema,
  originalSubtotalMinor: MinorUnitsSchema.nullable().optional(),
  productDiscountMinor: MinorUnitsSchema.nullable().optional(),
  globalOfferName: z.string().nullable().optional(),
  globalDiscountMinor: MinorUnitsSchema.nullable().optional(),
  couponCode: z.string().nullable().optional(),
  couponDiscountMinor: MinorUnitsSchema.nullable().optional(),
  totalDiscountMinor: MinorUnitsSchema.nullable().optional(),
  alreadyRefundedMinor: MinorUnitsSchema,
  remainingRefundableMinor: MinorUnitsSchema,
});
export type RefundRequestOrderSnapshotDto = z.infer<typeof RefundRequestOrderSnapshotDtoSchema>;

export const RefundRequestDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  orderId: ObjectIdSchema,
  orderNumber: trimmedStringSchema(4, 32, 'Order number'),
  userId: ObjectIdSchema,
  customerName: trimmedStringSchema(1, 160, 'Customer name'),
  customerEmail: z.string().nullable().optional(),
  paymentMethod: PaymentMethodSchema,
  isFullOrder: z.boolean(),
  items: z.array(RefundRequestItemSnapshotDtoSchema),
  reason: RefundRequestReasonSchema,
  note: z.string(),
  evidenceImages: z.array(RefundEvidenceImageDtoSchema).max(REFUND_REQUEST_MAX_EVIDENCE_IMAGES),
  currency: CurrencyCodeSchema,
  orderTotalMinor: MinorUnitsSchema,
  requestedAmountMinor: PositiveMinorUnitsSchema,
  approvedAmountMinor: PositiveMinorUnitsSchema.nullable(),
  status: RefundRequestStatusSchema,
  adminNote: z.string().nullable(),
  reviewedBy: ObjectIdSchema.nullable(),
  reviewedAt: IsoDateSchema.nullable(),
  refundedAt: IsoDateSchema.nullable(),
  ledgerEntryId: ObjectIdSchema.nullable(),
  paymentRefundRef: z.string().nullable(),
  stripeRefundAttempted: z.boolean(),
  stripeRefundError: z.string().nullable(),
  orderSnapshot: RefundRequestOrderSnapshotDtoSchema.optional(),
  version: VersionSchema,
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export type RefundRequestDto = z.infer<typeof RefundRequestDtoSchema>;

export const RefundRequestEligibilityDtoSchema = z.strictObject({
  eligible: z.boolean(),
  reasonCode: z.string().nullable(),
  reasonMessage: z.string().nullable(),
  returnWindowDays: z.number().int().min(1),
  windowEndsAt: IsoDateSchema.nullable(),
  orderTotalMinor: MinorUnitsSchema,
  alreadyRefundedMinor: MinorUnitsSchema,
  remainingRefundableMinor: MinorUnitsSchema,
  hasActiveRequest: z.boolean(),
  currency: CurrencyCodeSchema,
});
export type RefundRequestEligibilityDto = z.infer<typeof RefundRequestEligibilityDtoSchema>;

export const CustomerOrderRefundContextDtoSchema = z.strictObject({
  eligibility: RefundRequestEligibilityDtoSchema,
  requests: z.array(RefundRequestDtoSchema),
});
export type CustomerOrderRefundContextDto = z.infer<typeof CustomerOrderRefundContextDtoSchema>;

export const AdminRefundRequestsQuerySchema = z.strictObject({
  status: RefundRequestStatusSchema.optional(),
  orderId: ObjectIdSchema.optional(),
  search: trimmedStringSchema(1, 80, 'Search').optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AdminRefundRequestsQuery = z.infer<typeof AdminRefundRequestsQuerySchema>;

export const AdminRefundRequestsCountsDtoSchema = z.strictObject({
  ALL: z.number().int().min(0),
  PENDING: z.number().int().min(0),
  APPROVED: z.number().int().min(0),
  REJECTED: z.number().int().min(0),
  REFUNDED: z.number().int().min(0),
});
export type AdminRefundRequestsCountsDto = z.infer<typeof AdminRefundRequestsCountsDtoSchema>;

export const AdminRefundRequestsListDtoSchema = z.strictObject({
  items: z.array(RefundRequestDtoSchema),
  counts: AdminRefundRequestsCountsDtoSchema,
});
export type AdminRefundRequestsListDto = z.infer<typeof AdminRefundRequestsListDtoSchema>;
