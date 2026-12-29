import { z } from 'zod';
import { IsoCalendarDateSchema, ObjectIdSchema, trimmedStringSchema } from './primitives.js';

export const CORRELATION_ID_HEADER = 'X-Correlation-Id';
const SAFE_CORRELATION_ID_REGEX = /^[a-zA-Z0-9._-]{8,128}$/;

export const CorrelationIdSchema = z
  .string()
  .trim()
  .regex(SAFE_CORRELATION_ID_REGEX, 'Correlation ID must be 8-128 safe ASCII characters');
export type CorrelationId = z.infer<typeof CorrelationIdSchema>;

export function resolveCorrelationId(inboundHeader?: string | null): CorrelationId {
  if (typeof inboundHeader === 'string') {
    const parsed = CorrelationIdSchema.safeParse(inboundHeader);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return globalThis.crypto.randomUUID();
}

export const PaginationMetaSchema = z.strictObject({
  nextCursor: z.string().min(1).nullable(),
  limit: z.number().int().min(1).max(100),
});
export type PaginationMeta = z.infer<typeof PaginationMetaSchema>;

export const ListQuerySchema = z.strictObject({
  cursor: z.string().trim().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: trimmedStringSchema(1, 100, 'Search query').optional(),
  from: IsoCalendarDateSchema.optional(),
  to: IsoCalendarDateSchema.optional(),
});
export type ListQuery = z.infer<typeof ListQuerySchema>;

export const COMMON_ERROR_CODES = [
  'VALIDATION_ERROR',
  'INVALID_STATE_INPUT',
  'FILTER_INVALID',
  'CURSOR_INVALID',
  'DATE_RANGE_INVALID',
  'UNAUTHENTICATED',
  'SESSION_REVOKED',
  'FORBIDDEN',
  'VERIFICATION_REQUIRED',
  'ACCOUNT_SUSPENDED',
  'ACCOUNT_NOT_ACTIVE',
  'NOT_FOUND',
  'VERSION_CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'INVALID_TRANSITION',
  'DUPLICATE',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'TEMPORARY_UNAVAILABLE',
  'UNAVAILABLE',
  'NOT_READY',
] as const;

export const ApiErrorCodeSchema = z.union([
  z.enum(COMMON_ERROR_CODES),
  trimmedStringSchema(2, 64, 'Error code').regex(
    /^[A-Z][A-Z0-9_]*$/,
    'Error code must be UPPER_SNAKE_CASE',
  ),
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorDetailSchema = z.strictObject({
  field: z.string().trim().min(1).max(120).optional(),
  code: trimmedStringSchema(2, 64, 'Detail error code'),
  message: trimmedStringSchema(1, 500, 'Detail error message'),
  productId: ObjectIdSchema.optional(),
});
export type ApiErrorDetail = z.infer<typeof ApiErrorDetailSchema>;

export const ApiErrorPayloadSchema = z.strictObject({
  code: ApiErrorCodeSchema,
  message: trimmedStringSchema(1, 500, 'Error message'),
  details: z.array(ApiErrorDetailSchema).max(100).optional(),
});
export type ApiErrorPayload = z.infer<typeof ApiErrorPayloadSchema>;

export const ErrorEnvelopeSchema = z.strictObject({
  success: z.literal(false),
  error: ApiErrorPayloadSchema,
  correlationId: CorrelationIdSchema,
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

export function createSuccessEnvelopeSchema<T extends z.ZodType>(dataSchema: T) {
  return z.strictObject({
    success: z.literal(true),
    data: dataSchema,
    meta: PaginationMetaSchema.optional(),
    correlationId: CorrelationIdSchema,
  });
}

export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  meta?: PaginationMeta;
  correlationId: CorrelationId;
}

export function buildSuccessEnvelope<T>(
  data: T,
  correlationId: CorrelationId,
  meta?: PaginationMeta,
): SuccessEnvelope<T> {
  if (meta !== undefined) {
    return {
      success: true,
      data,
      meta,
      correlationId,
    };
  }
  return {
    success: true,
    data,
    correlationId,
  };
}

export function buildErrorEnvelope(
  code: ApiErrorCode,
  message: string,
  correlationId: CorrelationId,
  details?: ApiErrorDetail[],
): ErrorEnvelope {
  return ErrorEnvelopeSchema.parse({
    success: false,
    error: {
      code,
      message,
      ...(details !== undefined && details.length > 0 ? { details } : {}),
    },
    correlationId,
  });
}

export const TRANSPORT_EXCEPTIONS = {
  AUTH_NEXTAUTH: {
    apiId: 'API-006',
    pathPattern: '/api/auth/[...nextauth]',
    envelopeType: 'Auth.js native response/cookie format',
  },
  STRIPE_WEBHOOK: {
    apiId: 'API-040',
    pathPattern: '/api/webhooks/stripe',
    envelopeType: 'Raw request body + provider ack { received: true }',
  },
} as const;
