import crypto from 'node:crypto';
import {
  DEFAULT_MEDIA_MAX_UPLOAD_BYTES,
  MEDIA_ALLOWED_MIME_TYPES,
  MediaCleanupJobPayloadSchema,
  MediaPurposeSchema,
  MediaUploadResponseSchema,
  ObjectIdSchema,
  type AggregateType,
  type CorrelationId,
  type MediaPurpose,
  type MediaUploadResponse,
} from '@quickcart/contracts';
import {
  CloudinaryMediaError,
  destroyImageFromCloudinary,
  uploadImageToCloudinary,
  type CloudinaryMediaConfig,
  type CloudinaryMediaTransport,
} from '@quickcart/integrations';
import {
  type MediaReferenceCheckResult,
  type OperationJobAttrs,
  checkMediaPublicIdReferences,
  enqueueOperationJob,
  findUserByIdLean,
  type PersistenceSession,
} from '@quickcart/persistence';
import type { Types } from 'mongoose';
import { WorkExecutionError } from '../../durable-work.js';
import { MediaDomainError } from './errors.js';
import { DEFAULT_UPLOAD_REF_TTL_SECONDS, createSignedUploadRef } from './signing.js';

export interface MediaUploadServiceContext {
  cloudinary: CloudinaryMediaConfig;
  uploadRefHmacKey: string;
  correlationId: CorrelationId;
  now?: Date;
  ttlSeconds?: number;
  transport?: CloudinaryMediaTransport;
  fetchImpl?: typeof fetch;
}

export interface MediaCleanupJobResult {
  outcome: 'deleted' | 'not_found' | 'skipped_referenced';
  source?: 'user' | 'groceryitem' | 'order' | 'refundrequest';
}

function buildAbandonedMediaCleanupOperationKey(publicId: string): string {
  const digest = crypto.createHash('sha256').update(publicId, 'utf8').digest('hex').slice(0, 28);
  return `media-cleanup:abandoned:${digest}`;
}

function buildReplacedMediaCleanupOperationKey(publicId: string, correlationId: string): string {
  const digest = crypto
    .createHash('sha256')
    .update(`${publicId}:${correlationId}`, 'utf8')
    .digest('hex')
    .slice(0, 28);
  return `media-cleanup:replaced:${digest}`;
}

export async function enqueueMediaCleanupForReplacedAsset(
  input: {
    publicId: string;
    sourceEntityType: AggregateType;
    sourceEntityId: string;
    correlationId: string;
    nextAttemptAt?: Date;
  },
  session?: PersistenceSession,
): Promise<void> {
  const trimmed = input.publicId.trim();
  if (!trimmed) {
    return;
  }

  await enqueueOperationJob(
    {
      jobType: 'MediaCleanup',
      operationKey: buildReplacedMediaCleanupOperationKey(trimmed, input.correlationId),
      aggregateType: input.sourceEntityType,
      aggregateId: input.sourceEntityId,
      payload: {
        publicId: trimmed,
        sourceEntityType: input.sourceEntityType,
        sourceEntityId: input.sourceEntityId,
      },
      ...(input.nextAttemptAt ? { nextAttemptAt: input.nextAttemptAt } : {}),
    },
    session,
  );
}

/**
 * API-018: Validates binary magic bytes and size, uploads to Cloudinary,
 * returns a short-lived signed `uploadRef`, and schedules delayed cleanup
 * in case the user abandons before saving a profile or product.
 */
export async function uploadValidatedMedia(
  input: {
    actorId: string;
    purpose: MediaPurpose;
    bytes: Uint8Array;
    declaredMimeType?: string;
    fileName?: string;
  },
  ctx: MediaUploadServiceContext,
): Promise<MediaUploadResponse> {
  const parsedPurpose = MediaPurposeSchema.safeParse(input.purpose);
  if (!parsedPurpose.success) {
    throw new MediaDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: 'Media upload purpose must be "avatar", "product", or "refund_evidence".',
      details: [
        {
          field: 'purpose',
          code: 'VALIDATION_ERROR',
          message: 'Allowed purposes are "avatar", "product", and "refund_evidence".',
        },
      ],
    });
  }

  const parsedActorId = ObjectIdSchema.safeParse(input.actorId);
  if (!parsedActorId.success) {
    throw new MediaDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  const actor = await findUserByIdLean(parsedActorId.data);
  if (!actor) {
    throw new MediaDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new MediaDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'Account has been suspended.',
    });
  }
  if (parsedPurpose.data === 'product' && (actor.role !== 'admin' || actor.status !== 'Active')) {
    throw new MediaDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active administrator access is required to upload catalog product images.',
    });
  }

  const now = ctx.now ?? new Date();
  const maxUploadBytes = ctx.cloudinary.maxUploadBytes ?? DEFAULT_MEDIA_MAX_UPLOAD_BYTES;
  const ttlSeconds = ctx.ttlSeconds ?? DEFAULT_UPLOAD_REF_TTL_SECONDS;
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

  let uploaded;
  try {
    uploaded = await uploadImageToCloudinary(
      {
        purpose: parsedPurpose.data,
        bytes: input.bytes,
        ...(input.declaredMimeType ? { declaredMimeType: input.declaredMimeType } : {}),
        ...(input.fileName ? { fileName: input.fileName } : {}),
        now,
      },
      ctx.cloudinary,
      {
        ...(ctx.transport ? { transport: ctx.transport } : {}),
        ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
      },
    );
  } catch (error: unknown) {
    if (error instanceof CloudinaryMediaError) {
      throw new MediaDomainError({
        httpStatus: error.httpStatus,
        code: error.code,
        message: error.message,
      });
    }
    throw new MediaDomainError({
      httpStatus: 503,
      code: 'MEDIA_UNAVAILABLE',
      message: 'Media upload failed due to a temporary storage issue.',
    });
  }

  const uploadRef = createSignedUploadRef(
    {
      actorId: actor._id.toHexString(),
      purpose: parsedPurpose.data,
      imagePublicId: uploaded.publicId,
      imageUrl: uploaded.optimizedUrl,
      expiresAtMs: expiresAt.getTime(),
    },
    ctx.uploadRefHmacKey,
  );

  const cleanupAggregateType: AggregateType =
    parsedPurpose.data === 'avatar'
      ? 'User'
      : parsedPurpose.data === 'product'
        ? 'GroceryItem'
        : 'RefundRequest';

  // Schedule abandoned upload cleanup with a 5-minute grace window beyond uploadRef expiry.
  const cleanupRunAt = new Date(expiresAt.getTime() + 5 * 60_000);
  try {
    await enqueueOperationJob({
      jobType: 'MediaCleanup',
      operationKey: buildAbandonedMediaCleanupOperationKey(uploaded.publicId),
      aggregateType: cleanupAggregateType,
      aggregateId: actor._id.toHexString(),
      payload: {
        publicId: uploaded.publicId,
        sourceEntityType: cleanupAggregateType,
        sourceEntityId: actor._id.toHexString(),
      },
      nextAttemptAt: cleanupRunAt,
    });
  } catch {
    await destroyImageFromCloudinary(uploaded.publicId, ctx.cloudinary, {
      now,
      ...(ctx.transport ? { transport: ctx.transport } : {}),
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    }).catch(() => undefined);

    throw new MediaDomainError({
      httpStatus: 503,
      code: 'UNAVAILABLE',
      message: 'Unable to record uploaded media state right now. Please try again.',
    });
  }

  return MediaUploadResponseSchema.parse({
    uploadRef,
    imageUrl: uploaded.optimizedUrl,
    previewUrl: uploaded.optimizedUrl,
    purpose: parsedPurpose.data,
    mimeType: uploaded.mimeType,
    width: uploaded.width,
    height: uploaded.height,
    bytes: uploaded.bytes,
    maxUploadBytes,
    allowedMimeTypes: [...MEDIA_ALLOWED_MIME_TYPES],
    expiresAt: expiresAt.toISOString(),
  });
}

/**
 * Durable worker processor for `MediaCleanup` OperationJobs.
 * Verifies zero references across User avatars, GroceryItem images (active & archived),
 * and historical Order snapshots before deleting the Cloudinary object.
 */
export async function processMediaCleanupJob(
  job: OperationJobAttrs & { _id: Types.ObjectId },
  cloudinaryConfig: CloudinaryMediaConfig,
  options: {
    now?: Date;
    transport?: CloudinaryMediaTransport;
    fetchImpl?: typeof fetch;
    checkReferences?: (publicId: string) => Promise<MediaReferenceCheckResult>;
  } = {},
): Promise<MediaCleanupJobResult> {
  if (job.jobType !== 'MediaCleanup') {
    throw new WorkExecutionError(
      `Unsupported OperationJob type "${job.jobType}"`,
      'UNSUPPORTED_JOB_TYPE',
      false,
    );
  }

  const parsedPayload = MediaCleanupJobPayloadSchema.safeParse(job.payload);
  if (!parsedPayload.success) {
    throw new WorkExecutionError('Invalid MediaCleanup payload', 'INVALID_JOB_PAYLOAD', false);
  }

  const refCheckFn = options.checkReferences ?? checkMediaPublicIdReferences;
  const refCheck = await refCheckFn(parsedPayload.data.publicId);
  if (refCheck.referenced) {
    return {
      outcome: 'skipped_referenced',
      ...(refCheck.source ? { source: refCheck.source } : {}),
    };
  }

  try {
    const destroyResult = await destroyImageFromCloudinary(
      parsedPayload.data.publicId,
      cloudinaryConfig,
      {
        ...(options.now ? { now: options.now } : {}),
        ...(options.transport ? { transport: options.transport } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      },
    );

    return {
      outcome: destroyResult.outcome,
    };
  } catch (error: unknown) {
    if (error instanceof CloudinaryMediaError) {
      throw new WorkExecutionError(error.message, error.code, error.retryable);
    }
    throw new WorkExecutionError('Media cleanup failed unexpectedly', 'MEDIA_UNAVAILABLE', true);
  }
}
