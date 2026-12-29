import { z } from 'zod';
import {
  AggregateTypeSchema,
  AuditActorTypeSchema,
  ImplementedCollectionNameSchema,
  JobStatusSchema,
  OperationJobTypeSchema,
} from './enums.js';
import { CorrelationIdSchema } from './envelopes.js';
import { IsoDateSchema, ObjectIdSchema, trimmedStringSchema } from './primitives.js';

export const AUDIT_CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const AuditCalendarDateSchema = z
  .string()
  .trim()
  .regex(AUDIT_CALENDAR_DATE_REGEX, 'Date must be formatted as YYYY-MM-DD');

export const AUDIT_SORTS = ['newest', 'oldest'] as const;
export const AuditSortSchema = z.enum(AUDIT_SORTS);
export type AuditSort = z.infer<typeof AuditSortSchema>;

export const RECOVERY_RETRY_KINDS = ['job', 'outbox', 'webhook'] as const;
export const RecoveryRetryKindSchema = z.enum(RECOVERY_RETRY_KINDS);
export type RecoveryRetryKind = z.infer<typeof RecoveryRetryKindSchema>;

export const RECOVERY_FILTER_KINDS = [
  'all',
  'job',
  'outbox',
  'webhook',
  'payment',
  'refund',
  'reservation',
  'assignment',
  'custody',
] as const;
export const RecoveryFilterKindSchema = z.enum(RECOVERY_FILTER_KINDS);
export type RecoveryFilterKind = z.infer<typeof RecoveryFilterKindSchema>;

export const RECOVERY_QUEUE_STATUS_FILTERS = [
  'all',
  'Pending',
  'Processing',
  'Retry',
  'DeadLetter',
  'Failed',
  'Expired',
  'Mismatch',
  'RefundFailed',
  'RefundPending',
  'Held',
] as const;
export const RecoveryQueueStatusFilterSchema = z.enum(RECOVERY_QUEUE_STATUS_FILTERS);
export type RecoveryQueueStatusFilter = z.infer<typeof RecoveryQueueStatusFilterSchema>;

export const RECOVERY_CATEGORIES = [
  'operation_job',
  'event_outbox',
  'webhook_event',
  'payment_failed',
  'payment_expired',
  'payment_mismatch',
  'refund_failed',
  'refund_pending',
  'reservation_overdue',
  'assignment_expired',
  'assignment_failed',
  'delivery_custody_held',
] as const;
export const RecoveryCategorySchema = z.enum(RECOVERY_CATEGORIES);
export type RecoveryCategory = z.infer<typeof RecoveryCategorySchema>;

export const RECOVERY_ALLOWED_ACTIONS = [
  'retry_work',
  'inspect_payment',
  'reconcile_payment',
  'retry_refund',
  'inspect_order',
  'inspect_dispatch',
  'resolve_custody',
] as const;
export const RecoveryAllowedActionSchema = z.enum(RECOVERY_ALLOWED_ACTIONS);
export type RecoveryAllowedAction = z.infer<typeof RecoveryAllowedActionSchema>;

export const AuditQuerySchema = z.strictObject({
  actorId: ObjectIdSchema.optional(),
  entityType: AggregateTypeSchema.optional(),
  entityId: ObjectIdSchema.optional(),
  action: trimmedStringSchema(1, 80, 'Audit action').optional(),
  from: AuditCalendarDateSchema.optional(),
  to: AuditCalendarDateSchema.optional(),
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: AuditSortSchema.default('newest'),
});
export type AuditQuery = z.infer<typeof AuditQuerySchema>;

export const AuditEntryDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  actorType: AuditActorTypeSchema,
  actorId: ObjectIdSchema.nullable(),
  actorName: trimmedStringSchema(1, 120, 'Actor name').optional(),
  action: trimmedStringSchema(2, 80, 'Audit action'),
  entityType: AggregateTypeSchema,
  entityId: ObjectIdSchema,
  before: z.record(z.string(), z.unknown()).optional(),
  after: z.record(z.string(), z.unknown()).optional(),
  reason: trimmedStringSchema(1, 500, 'Audit reason').optional(),
  correlationId: CorrelationIdSchema,
  occurredAt: IsoDateSchema,
});
export type AuditEntryDto = z.infer<typeof AuditEntryDtoSchema>;

export const RecoveryQueueQuerySchema = z.strictObject({
  kind: RecoveryFilterKindSchema.default('all'),
  status: RecoveryQueueStatusFilterSchema.default('all'),
  from: AuditCalendarDateSchema.optional(),
  to: AuditCalendarDateSchema.optional(),
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type RecoveryQueueQuery = z.infer<typeof RecoveryQueueQuerySchema>;

export const RecoveryItemDtoSchema = z.strictObject({
  id: ObjectIdSchema,
  kind: z.enum([
    'job',
    'outbox',
    'webhook',
    'payment',
    'refund',
    'reservation',
    'assignment',
    'custody',
  ]),
  category: RecoveryCategorySchema,
  collection: ImplementedCollectionNameSchema,
  aggregateType: AggregateTypeSchema,
  aggregateId: ObjectIdSchema,
  title: trimmedStringSchema(1, 160, 'Recovery title'),
  summary: trimmedStringSchema(1, 500, 'Recovery summary'),
  status: trimmedStringSchema(1, 64, 'Recovery status'),
  retryable: z.boolean(),
  allowedActions: z.array(RecoveryAllowedActionSchema),
  jobType: OperationJobTypeSchema.optional(),
  eventType: trimmedStringSchema(1, 120, 'Event type').optional(),
  attemptCount: z.number().int().min(0).optional(),
  maxAttempts: z.number().int().min(1).optional(),
  lastErrorCode: trimmedStringSchema(1, 64, 'Error code').optional(),
  failureReason: trimmedStringSchema(1, 500, 'Failure reason').optional(),
  nextAttemptAt: IsoDateSchema.optional(),
  leaseUntil: IsoDateSchema.nullable().optional(),
  leaseActive: z.boolean(),
  occurredAt: IsoDateSchema,
  orderId: ObjectIdSchema.optional(),
  orderNumber: trimmedStringSchema(1, 64, 'Order number').optional(),
  deepLink: trimmedStringSchema(1, 200, 'Deep link').optional(),
  resolvedAt: IsoDateSchema.nullable().optional(),
  resolvedBy: ObjectIdSchema.nullable().optional(),
  resolutionReason: trimmedStringSchema(1, 500, 'Resolution reason').optional(),
  version: z.number().int().min(0).optional(),
});
export type RecoveryItemDto = z.infer<typeof RecoveryItemDtoSchema>;

export const RecoveryRetryInputSchema = z.strictObject({
  reason: trimmedStringSchema(3, 500, 'Reason'),
});
export type RecoveryRetryInput = z.infer<typeof RecoveryRetryInputSchema>;

export const RecoveryRetryResultDtoSchema = z.strictObject({
  kind: RecoveryRetryKindSchema,
  id: ObjectIdSchema,
  status: JobStatusSchema,
  maxAttempts: z.number().int().min(1).max(50),
  nextAttemptAt: IsoDateSchema,
  resolvedAt: IsoDateSchema,
  resolvedBy: ObjectIdSchema,
  resolutionReason: trimmedStringSchema(1, 500, 'Resolution reason'),
  auditLogId: ObjectIdSchema,
});
export type RecoveryRetryResultDto = z.infer<typeof RecoveryRetryResultDtoSchema>;

export const RECONCILIATION_ANOMALY_KINDS = [
  'inventory_counter_mismatch',
  'reservation_overdue',
  'orphaned_order_reference',
  'unmatched_paid_payment_attempt',
  'refund_order_mismatch',
  'stuck_processing_lease',
  'unresolved_failed_custody',
  'failed_outbox_event',
] as const;
export const ReconciliationAnomalyKindSchema = z.enum(RECONCILIATION_ANOMALY_KINDS);
export type ReconciliationAnomalyKind = z.infer<typeof ReconciliationAnomalyKindSchema>;

export const ReconciliationFindingDtoSchema = z.strictObject({
  kind: ReconciliationAnomalyKindSchema,
  severity: z.enum(['warning', 'critical']),
  collection: ImplementedCollectionNameSchema,
  entityId: ObjectIdSchema,
  summary: trimmedStringSchema(1, 500, 'Summary'),
  detectedAt: IsoDateSchema,
});
export type ReconciliationFindingDto = z.infer<typeof ReconciliationFindingDtoSchema>;

export const ReconciliationReportDtoSchema = z.strictObject({
  checkedAt: IsoDateSchema,
  totalFindings: z.number().int().min(0),
  findings: z.array(ReconciliationFindingDtoSchema),
});
export type ReconciliationReportDto = z.infer<typeof ReconciliationReportDtoSchema>;
