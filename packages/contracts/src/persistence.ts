import { z } from 'zod';
import {
  AccountTokenPurposeSchema,
  AggregateTypeSchema,
  AuditActorTypeSchema,
  EventAudienceKindSchema,
  ImplementedCollectionNameSchema,
  JobStatusSchema,
  NotificationResourceTypeSchema,
  OperationJobTypeSchema,
  PaymentMethodSchema,
  UserRoleSchema,
} from './enums.js';
import { CorrelationIdSchema } from './envelopes.js';
import {
  EmailSchema,
  GeoPointSchema,
  MinorUnitsSchema,
  ObjectIdSchema,
  PhoneE164Schema,
  trimmedStringSchema,
  VersionSchema,
  hasForbiddenOperatorKey,
} from './primitives.js';

const SAFE_IDENTIFIER_REGEX = /^[a-zA-Z0-9._:-]+$/;
const SAFE_ERROR_CODE_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;
const ISO_4217_CURRENCY_REGEX = /^[A-Z]{3}$/;

const FORBIDDEN_SENSITIVE_FIELD_NAMES = new Set([
  'otp',
  'otpcode',
  'plaintextotp',
  'password',
  'passwordhash',
  'token',
  'rawtoken',
  'tokendigest',
  'resettoken',
  'verificationtoken',
  'secret',
  'clientsecret',
  'webhooksecret',
  'signingkey',
  'hmackey',
  'encryptionkey',
  'ciphertext',
  'authtag',
  'verifier',
  'cardnumber',
  'cvv',
  'cvc',
  'pan',
  'rawpayload',
  'rawwebhookpayload',
  'authorization',
  'cookie',
  'mongodb_uri',
  'mongouri',
]);

export function hasForbiddenSensitiveField(input: unknown): boolean {
  if (input === null || typeof input !== 'object') {
    return false;
  }
  if (input instanceof Date) {
    return false;
  }
  if (Array.isArray(input)) {
    return input.some((entry) => hasForbiddenSensitiveField(entry));
  }

  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (FORBIDDEN_SENSITIVE_FIELD_NAMES.has(key.toLowerCase())) {
      return true;
    }
    if (hasForbiddenSensitiveField(value)) {
      return true;
    }
  }
  return false;
}

export function isValidIanaTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export const TimeZoneSchema = trimmedStringSchema(1, 64, 'Time zone').refine(
  isValidIanaTimeZone,
  'Time zone must be a valid IANA time zone identifier',
);

export const CurrencyCodeSchema = z
  .string()
  .trim()
  .regex(ISO_4217_CURRENCY_REGEX, 'Currency must be a 3-letter uppercase ISO 4217 code');

export const BusinessHoursSlotSchema = z
  .strictObject({
    day: z.number().int().min(0).max(6),
    startMinute: z.number().int().min(0).max(1439),
    endMinute: z.number().int().min(1).max(1440),
  })
  .refine((slot) => slot.endMinute > slot.startMinute, {
    message: 'endMinute must be greater than startMinute',
    path: ['endMinute'],
  });
export type BusinessHoursSlot = z.infer<typeof BusinessHoursSlotSchema>;

export const BusinessHoursArraySchema = z
  .array(BusinessHoursSlotSchema)
  .max(42)
  .refine(
    (slots) => {
      const byDay = new Map<number, Array<{ startMinute: number; endMinute: number }>>();
      for (const slot of slots) {
        const list = byDay.get(slot.day) ?? [];
        list.push({ startMinute: slot.startMinute, endMinute: slot.endMinute });
        byDay.set(slot.day, list);
      }

      for (const daySlots of byDay.values()) {
        const sorted = [...daySlots].sort((a, b) => a.startMinute - b.startMinute);
        for (let i = 1; i < sorted.length; i++) {
          const prev = sorted[i - 1];
          const curr = sorted[i];
          if (prev && curr && curr.startMinute < prev.endMinute) {
            return false;
          }
        }
      }
      return true;
    },
    { message: 'Business hours intervals on the same day must not overlap' },
  );

export const StoreSettingsInputSchema = z
  .strictObject({
    storeKey: z.literal('default').default('default'),
    name: trimmedStringSchema(2, 120, 'Store name'),
    contactPhone: PhoneE164Schema.optional(),
    contactEmail: EmailSchema.optional(),
    location: GeoPointSchema.optional(),
    deliveryRadiusMeters: z.number().int().positive().max(100_000),
    currency: CurrencyCodeSchema,
    timeZone: TimeZoneSchema,
    businessHours: BusinessHoursArraySchema,
    isOrderingEnabled: z.boolean(),
    closedReason: trimmedStringSchema(1, 300, 'Closed reason').optional(),
    minimumSubtotalMinor: MinorUnitsSchema,
    deliveryFeeMinor: MinorUnitsSchema,
    freeDeliveryThresholdMinor: MinorUnitsSchema,
    enabledPaymentMethods: z
      .array(PaymentMethodSchema)
      .max(2)
      .refine((methods) => new Set(methods).size === methods.length, {
        message: 'enabledPaymentMethods must not contain duplicates',
      }),
    courierPayoutMinor: MinorUnitsSchema,
    reservationMinutes: z.number().int().min(1).max(1440),
    offerMinutes: z.number().int().min(1).max(1440),
    staleLocationSeconds: z.number().int().min(5).max(3600),
    taxPolicyVersion: trimmedStringSchema(1, 64, 'Tax policy version').optional(),
    version: VersionSchema.default(0),
    adminGuardVersion: VersionSchema.default(0),
    updatedBy: ObjectIdSchema.nullable().default(null),
  })
  .refine((data) => !data.isOrderingEnabled || data.location !== undefined, {
    message: 'Confirmed store location is required before enabling ordering',
    path: ['location'],
  });
export type StoreSettingsInput = z.input<typeof StoreSettingsInputSchema>;

/**
 * Unapproved PRD BR-01..BR-12 baseline values explicitly tagged for Stage 02
 * development seeding only. Ordering remains disabled and store location /
 * enabled payment methods remain unconfigured until owner sign-off.
 */
export const STAGE_02_PROPOSED_DEV_SEED_DEFAULTS = {
  storeKey: 'default',
  name: 'QuickCart Development Store (Unapproved Defaults)',
  deliveryRadiusMeters: 5000,
  currency: 'INR',
  timeZone: 'Asia/Kolkata',
  businessHours: [],
  isOrderingEnabled: false,
  closedReason: 'Ordering disabled pending Stage 00/04 store location and policy approval',
  minimumSubtotalMinor: 10_000,
  deliveryFeeMinor: 3_000,
  freeDeliveryThresholdMinor: 50_000,
  enabledPaymentMethods: [],
  courierPayoutMinor: 4_000,
  reservationMinutes: 30,
  offerMinutes: 5,
  staleLocationSeconds: 30,
  version: 0,
  adminGuardVersion: 0,
  updatedBy: null,
} as const satisfies StoreSettingsInput;

export const NotificationInputSchema = z
  .strictObject({
    userId: ObjectIdSchema,
    type: trimmedStringSchema(2, 64, 'Notification type').regex(
      SAFE_IDENTIFIER_REGEX,
      'Notification type contains unsupported characters',
    ),
    title: trimmedStringSchema(1, 120, 'Notification title'),
    body: trimmedStringSchema(1, 500, 'Notification body'),
    resourceType: NotificationResourceTypeSchema.optional(),
    resourceId: ObjectIdSchema.optional(),
    eventId: trimmedStringSchema(1, 128, 'Event ID').regex(
      SAFE_IDENTIFIER_REGEX,
      'Event ID contains unsupported characters',
    ),
    readAt: z.date().nullable().default(null),
    purgeAt: z.date().nullable().optional(),
  })
  .refine(
    (value) =>
      (value.resourceType === undefined && value.resourceId === undefined) ||
      (value.resourceType !== undefined && value.resourceId !== undefined),
    {
      message: 'resourceType and resourceId must either both be provided or both be omitted',
      path: ['resourceType'],
    },
  );
export type NotificationInput = z.input<typeof NotificationInputSchema>;

export const EventAudienceSchema = z
  .strictObject({
    kind: EventAudienceKindSchema,
    userIds: z.array(ObjectIdSchema).max(500).optional(),
    assignmentId: ObjectIdSchema.optional(),
    role: UserRoleSchema.optional(),
  })
  .superRefine((audience, ctx) => {
    if (audience.kind === 'user' && (!audience.userIds || audience.userIds.length !== 1)) {
      ctx.addIssue({
        code: 'custom',
        path: ['userIds'],
        message: 'Audience kind "user" requires exactly one userId',
      });
    }
    if (audience.kind === 'users' && (!audience.userIds || audience.userIds.length === 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['userIds'],
        message: 'Audience kind "users" requires at least one userId',
      });
    }
    if (audience.kind === 'assignment' && !audience.assignmentId) {
      ctx.addIssue({
        code: 'custom',
        path: ['assignmentId'],
        message: 'Audience kind "assignment" requires assignmentId',
      });
    }
    if (audience.kind === 'role' && !audience.role) {
      ctx.addIssue({
        code: 'custom',
        path: ['role'],
        message: 'Audience kind "role" requires role',
      });
    }
  });
export type EventAudience = z.infer<typeof EventAudienceSchema>;

export const SafeJsonRecordSchema = z
  .record(z.string().min(1).max(64), z.unknown())
  .refine((val) => !hasForbiddenOperatorKey(val), {
    message: 'Payload must not contain "$" operators or prototype keys',
  })
  .refine((val) => !hasForbiddenSensitiveField(val), {
    message: 'Payload must not contain secrets, OTPs, raw tokens, or card data',
  });

export const SafeErrorCodeSchema = trimmedStringSchema(2, 64, 'Error code').regex(
  SAFE_ERROR_CODE_REGEX,
  'Safe error code must be UPPER_SNAKE_CASE',
);

export const EventOutboxInputSchema = z
  .strictObject({
    eventId: trimmedStringSchema(1, 128, 'Event ID').regex(
      SAFE_IDENTIFIER_REGEX,
      'Event ID contains unsupported characters',
    ),
    eventType: trimmedStringSchema(2, 80, 'Event type').regex(
      SAFE_IDENTIFIER_REGEX,
      'Event type contains unsupported characters',
    ),
    aggregateType: AggregateTypeSchema,
    aggregateId: ObjectIdSchema,
    aggregateVersion: VersionSchema,
    audience: EventAudienceSchema,
    payload: SafeJsonRecordSchema,
    status: JobStatusSchema.default('Pending'),
    attemptCount: z.number().int().min(0).max(100).default(0),
    maxAttempts: z.number().int().min(1).max(50).default(5),
    nextAttemptAt: z.date().optional(),
    leaseUntil: z.date().nullable().default(null),
    leaseToken: trimmedStringSchema(8, 128, 'Lease token').nullable().default(null),
    processedAt: z.date().nullable().default(null),
    lastErrorCode: SafeErrorCodeSchema.optional(),
    resolvedAt: z.date().nullable().default(null),
    resolvedBy: ObjectIdSchema.nullable().default(null),
    resolutionReason: trimmedStringSchema(1, 500, 'Resolution reason').optional(),
    purgeAt: z.date().nullable().optional(),
  })
  .refine((entry) => entry.resolvedAt === null || Boolean(entry.resolutionReason), {
    message: 'resolutionReason is required when resolvedAt is set',
    path: ['resolutionReason'],
  })
  .refine(
    (entry) =>
      entry.purgeAt === undefined ||
      entry.purgeAt === null ||
      entry.status === 'Completed' ||
      entry.status === 'DeadLetter',
    {
      message: 'Unresolved outbox events cannot set purgeAt',
      path: ['purgeAt'],
    },
  );
export type EventOutboxInput = z.input<typeof EventOutboxInputSchema>;

export const AuditLogInputSchema = z
  .strictObject({
    actorType: AuditActorTypeSchema,
    actorId: ObjectIdSchema.nullable().default(null),
    action: trimmedStringSchema(2, 80, 'Audit action').regex(
      SAFE_IDENTIFIER_REGEX,
      'Audit action contains unsupported characters',
    ),
    entityType: AggregateTypeSchema,
    entityId: ObjectIdSchema,
    before: SafeJsonRecordSchema.optional(),
    after: SafeJsonRecordSchema.optional(),
    reason: trimmedStringSchema(1, 500, 'Audit reason').optional(),
    correlationId: CorrelationIdSchema,
    operationKey: trimmedStringSchema(4, 160, 'Operation key').regex(
      SAFE_IDENTIFIER_REGEX,
      'Operation key contains unsupported characters',
    ),
    occurredAt: z.date().optional(),
  })
  .superRefine((entry, ctx) => {
    if (entry.actorType === 'User' && entry.actorId === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['actorId'],
        message: 'actorId is required when actorType is "User"',
      });
    }
  });
export type AuditLogInput = z.input<typeof AuditLogInputSchema>;

export const PaymentSessionCreateJobPayloadSchema = z.strictObject({
  orderId: ObjectIdSchema,
  paymentAttemptId: ObjectIdSchema,
  providerIdempotencyKey: trimmedStringSchema(8, 160, 'Provider idempotency key'),
});

export const PaymentReconcileJobPayloadSchema = z.strictObject({
  orderId: ObjectIdSchema,
  paymentAttemptId: ObjectIdSchema,
  stripeSessionId: trimmedStringSchema(4, 160, 'Stripe session ID').optional(),
  stripePaymentIntentId: trimmedStringSchema(4, 160, 'Stripe payment intent ID').optional(),
});

export const RefundSubmitJobPayloadSchema = z.strictObject({
  refundId: ObjectIdSchema,
  orderId: ObjectIdSchema,
  paymentAttemptId: ObjectIdSchema,
  providerIdempotencyKey: trimmedStringSchema(8, 160, 'Provider idempotency key'),
  providerOperationVersion: z.number().int().min(1).max(1000).default(1),
});

export const RefundReconcileJobPayloadSchema = z.strictObject({
  refundId: ObjectIdSchema,
  orderId: ObjectIdSchema,
  paymentAttemptId: ObjectIdSchema,
  stripeRefundId: trimmedStringSchema(4, 160, 'Stripe refund ID').optional(),
});

export const AccountMessageJobPayloadSchema = z.strictObject({
  userId: ObjectIdSchema,
  purpose: AccountTokenPurposeSchema,
  templateKey: trimmedStringSchema(2, 80, 'Template key').regex(SAFE_IDENTIFIER_REGEX),
  encryptedMessageCiphertext: trimmedStringSchema(8, 4096, 'Encrypted payload').optional(),
  encryptedMessageKeyId: trimmedStringSchema(1, 64, 'Encryption key ID').optional(),
});

export const MediaCleanupJobPayloadSchema = z.strictObject({
  publicId: trimmedStringSchema(2, 256, 'Cloudinary public ID'),
  sourceEntityType: AggregateTypeSchema.optional(),
  sourceEntityId: ObjectIdSchema.optional(),
});

export const RetentionJobPayloadSchema = z.strictObject({
  policyVersion: trimmedStringSchema(1, 64, 'Retention policy version'),
  targetCollection: ImplementedCollectionNameSchema,
  cutoffBeforeIso: z.iso.datetime(),
});

export const OPERATION_JOB_PAYLOAD_SCHEMAS = {
  PaymentSessionCreate: PaymentSessionCreateJobPayloadSchema,
  PaymentReconcile: PaymentReconcileJobPayloadSchema,
  RefundSubmit: RefundSubmitJobPayloadSchema,
  RefundReconcile: RefundReconcileJobPayloadSchema,
  AccountMessage: AccountMessageJobPayloadSchema,
  MediaCleanup: MediaCleanupJobPayloadSchema,
  Retention: RetentionJobPayloadSchema,
} as const satisfies Record<z.infer<typeof OperationJobTypeSchema>, z.ZodType>;

export type OperationJobPayloadByType = {
  PaymentSessionCreate: z.infer<typeof PaymentSessionCreateJobPayloadSchema>;
  PaymentReconcile: z.infer<typeof PaymentReconcileJobPayloadSchema>;
  RefundSubmit: z.infer<typeof RefundSubmitJobPayloadSchema>;
  RefundReconcile: z.infer<typeof RefundReconcileJobPayloadSchema>;
  AccountMessage: z.infer<typeof AccountMessageJobPayloadSchema>;
  MediaCleanup: z.infer<typeof MediaCleanupJobPayloadSchema>;
  Retention: z.infer<typeof RetentionJobPayloadSchema>;
};

export const OperationJobInputSchema = z
  .strictObject({
    jobType: OperationJobTypeSchema,
    operationKey: trimmedStringSchema(4, 160, 'Operation key').regex(
      SAFE_IDENTIFIER_REGEX,
      'Operation key contains unsupported characters',
    ),
    aggregateType: AggregateTypeSchema,
    aggregateId: ObjectIdSchema,
    payload: z.record(z.string().min(1).max(64), z.unknown()),
    status: JobStatusSchema.default('Pending'),
    attemptCount: z.number().int().min(0).max(100).default(0),
    maxAttempts: z.number().int().min(1).max(50).default(5),
    nextAttemptAt: z.date().optional(),
    leaseUntil: z.date().nullable().default(null),
    leaseToken: trimmedStringSchema(8, 128, 'Lease token').nullable().default(null),
    processedAt: z.date().nullable().default(null),
    lastErrorCode: SafeErrorCodeSchema.optional(),
    resolvedAt: z.date().nullable().default(null),
    resolvedBy: ObjectIdSchema.nullable().default(null),
    resolutionReason: trimmedStringSchema(1, 500, 'Resolution reason').optional(),
    purgeAt: z.date().nullable().optional(),
  })
  .superRefine((job, ctx) => {
    const payloadSchema = OPERATION_JOB_PAYLOAD_SCHEMAS[job.jobType];
    const parsedPayload = payloadSchema.safeParse(job.payload);
    if (!parsedPayload.success) {
      for (const issue of parsedPayload.error.issues) {
        ctx.addIssue({
          code: 'custom',
          path: ['payload', ...issue.path],
          message: issue.message,
        });
      }
    }
    if (job.resolvedAt !== null && !job.resolutionReason) {
      ctx.addIssue({
        code: 'custom',
        path: ['resolutionReason'],
        message: 'resolutionReason is required when resolvedAt is set',
      });
    }
    if (
      job.purgeAt !== undefined &&
      job.purgeAt !== null &&
      job.status !== 'Completed' &&
      job.status !== 'DeadLetter'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['purgeAt'],
        message: 'Unresolved OperationJob records cannot set purgeAt',
      });
    }
  });
export type OperationJobInput = z.input<typeof OperationJobInputSchema>;

export const BackoffConfigSchema = z.strictObject({
  baseDelayMs: z.number().int().min(10).max(60_000).default(1000),
  maxDelayMs: z.number().int().min(100).max(3_600_000).default(60_000),
  multiplier: z.number().min(1).max(10).default(2),
  jitterRatio: z.number().min(0).max(0.5).default(0.25),
});
export type BackoffConfig = z.infer<typeof BackoffConfigSchema>;

export const DEFAULT_BACKOFF_CONFIG: BackoffConfig = BackoffConfigSchema.parse({});

export const WorkLeaseConfigSchema = z.strictObject({
  defaultMaxAttempts: z.number().int().min(1).max(50).default(5),
  leaseDurationMs: z.number().int().min(500).max(600_000).default(30_000),
  pollIntervalMs: z.number().int().min(50).max(60_000).default(1_000),
  recoveryIntervalMs: z.number().int().min(100).max(300_000).default(5_000),
  recoveryBatchLimit: z.number().int().min(1).max(500).default(50),
});
export type WorkLeaseConfig = z.infer<typeof WorkLeaseConfigSchema>;

export const DEFAULT_WORK_LEASE_CONFIG: WorkLeaseConfig = WorkLeaseConfigSchema.parse({});

export const STAGE_00_IDEMPOTENCY_OPEN_DECISION = {
  decisionId: 'ASD-30-IDEMPOTENCY-REPLAY',
  status: 'PENDING_OWNER_APPROVAL',
  baselineCollectionsCount: 23,
  stage02CollectionsCount: 5,
  implementedStage02Deduplication: [
    'operationjobs.operationKey (unique)',
    'auditlogs.operationKey (unique)',
    'eventoutboxes.eventId (unique)',
    'notifications.(userId, eventId, type) (unique)',
  ],
  outstandingBlocker:
    'Generic HTTP Idempotency-Key + requestHash replay storage requires owner approval on whether to extend DSS v1.1 records or ratify a 24th idempotency collection.',
} as const;
