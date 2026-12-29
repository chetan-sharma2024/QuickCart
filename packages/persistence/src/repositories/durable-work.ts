import { Types, type Model } from 'mongoose';
import {
  DEFAULT_BACKOFF_CONFIG,
  DEFAULT_WORK_LEASE_CONFIG,
  EventOutboxInputSchema,
  ObjectIdSchema,
  OperationJobInputSchema,
  type BackoffConfig,
  type EventOutboxInput,
  type JobStatus,
  type OperationJobInput,
} from '@quickcart/contracts';
import { computeBoundedBackoffDelayMs, sanitizeSafeErrorCode } from '../backoff.js';
import { EventOutboxModel, type EventOutboxAttrs } from '../models/EventOutboxModel.js';
import { OperationJobModel, type OperationJobAttrs } from '../models/OperationJobModel.js';
import { isMongoDuplicateKeyError, type PersistenceSession } from '../transactions.js';

export type DurableWorkTarget = 'operationjobs' | 'eventoutboxes';

export interface DurableWorkRecord {
  _id: Types.ObjectId;
  status: JobStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  leaseUntil: Date | null;
  leaseToken: string | null;
  processedAt: Date | null;
  lastErrorCode?: string;
  purgeAt: Date | null;
}

function getWorkModel(
  target: DurableWorkTarget,
): Model<OperationJobAttrs> | Model<EventOutboxAttrs> {
  return target === 'operationjobs' ? OperationJobModel : EventOutboxModel;
}

export interface EnqueueOperationJobResult {
  created: boolean;
  deduplicated: boolean;
  job: OperationJobAttrs & { _id: Types.ObjectId };
}

export async function enqueueOperationJob(
  input: OperationJobInput,
  session?: PersistenceSession,
): Promise<EnqueueOperationJobResult> {
  const parsed = OperationJobInputSchema.parse(input);
  const aggregateIdObj = new Types.ObjectId(parsed.aggregateId);
  const resolvedByObj = parsed.resolvedBy ? new Types.ObjectId(parsed.resolvedBy) : null;

  try {
    const [createdDoc] = await OperationJobModel.create(
      [
        {
          jobType: parsed.jobType,
          operationKey: parsed.operationKey,
          aggregateType: parsed.aggregateType,
          aggregateId: aggregateIdObj,
          payload: parsed.payload,
          status: parsed.status,
          attemptCount: parsed.attemptCount,
          maxAttempts: parsed.maxAttempts,
          nextAttemptAt: parsed.nextAttemptAt ?? new Date(),
          leaseUntil: parsed.leaseUntil,
          leaseToken: parsed.leaseToken,
          processedAt: parsed.processedAt,
          ...(parsed.lastErrorCode !== undefined ? { lastErrorCode: parsed.lastErrorCode } : {}),
          resolvedAt: parsed.resolvedAt,
          resolvedBy: resolvedByObj,
          ...(parsed.resolutionReason !== undefined
            ? { resolutionReason: parsed.resolutionReason }
            : {}),
          purgeAt: parsed.purgeAt ?? null,
        },
      ],
      session ? { session } : undefined,
    );
    if (!createdDoc) {
      throw new Error('Failed to create OperationJob.');
    }
    return {
      created: true,
      deduplicated: false,
      job: createdDoc.toObject(),
    };
  } catch (error: unknown) {
    if (!isMongoDuplicateKeyError(error)) {
      throw error;
    }

    const existing = await OperationJobModel.findOne(
      { operationKey: parsed.operationKey },
      null,
      session ? { session } : undefined,
    )
      .lean()
      .exec();

    if (!existing) {
      throw error;
    }

    return {
      created: false,
      deduplicated: true,
      job: existing,
    };
  }
}

export interface EnqueueEventOutboxResult {
  created: boolean;
  deduplicated: boolean;
  event: EventOutboxAttrs & { _id: Types.ObjectId };
}

export async function enqueueEventOutbox(
  input: EventOutboxInput,
  session?: PersistenceSession,
): Promise<EnqueueEventOutboxResult> {
  const parsed = EventOutboxInputSchema.parse(input);
  const aggregateIdObj = new Types.ObjectId(parsed.aggregateId);

  try {
    const [createdDoc] = await EventOutboxModel.create(
      [
        {
          eventId: parsed.eventId,
          eventType: parsed.eventType,
          aggregateType: parsed.aggregateType,
          aggregateId: aggregateIdObj,
          aggregateVersion: parsed.aggregateVersion,
          audience: {
            kind: parsed.audience.kind,
            ...(parsed.audience.userIds
              ? { userIds: parsed.audience.userIds.map((id) => new Types.ObjectId(id)) }
              : {}),
            ...(parsed.audience.assignmentId
              ? { assignmentId: new Types.ObjectId(parsed.audience.assignmentId) }
              : {}),
            ...(parsed.audience.role !== undefined ? { role: parsed.audience.role } : {}),
          },
          payload: parsed.payload,
          status: parsed.status,
          attemptCount: parsed.attemptCount,
          maxAttempts: parsed.maxAttempts,
          nextAttemptAt: parsed.nextAttemptAt ?? new Date(),
          leaseUntil: parsed.leaseUntil,
          leaseToken: parsed.leaseToken,
          processedAt: parsed.processedAt,
          ...(parsed.lastErrorCode !== undefined ? { lastErrorCode: parsed.lastErrorCode } : {}),
          purgeAt: parsed.purgeAt ?? null,
        },
      ],
      session ? { session } : undefined,
    );
    if (!createdDoc) {
      throw new Error('Failed to create EventOutbox record.');
    }
    return {
      created: true,
      deduplicated: false,
      event: createdDoc.toObject(),
    };
  } catch (error: unknown) {
    if (!isMongoDuplicateKeyError(error)) {
      throw error;
    }

    const existing = await EventOutboxModel.findOne(
      { eventId: parsed.eventId },
      null,
      session ? { session } : undefined,
    )
      .lean()
      .exec();

    if (!existing) {
      throw error;
    }

    return {
      created: false,
      deduplicated: true,
      event: existing,
    };
  }
}

export interface ClaimWorkOptions {
  now?: Date;
  leaseDurationMs?: number;
  leaseToken?: string;
  jobTypes?: readonly string[];
}

/**
 * DSS §20 atomic claim pattern:
 * Claims the earliest due Pending/Retry work item where attemptCount < maxAttempts,
 * atomically transitioning it to `Processing`, assigning a unique `leaseToken`,
 * setting `leaseUntil`, and incrementing `attemptCount`.
 */
export async function claimNextDueWork<T extends DurableWorkRecord = DurableWorkRecord>(
  target: DurableWorkTarget,
  options: ClaimWorkOptions = {},
): Promise<T | null> {
  const now = options.now ?? new Date();
  const leaseDurationMs = options.leaseDurationMs ?? DEFAULT_WORK_LEASE_CONFIG.leaseDurationMs;
  const leaseUntil = new Date(now.getTime() + leaseDurationMs);
  const leaseToken = options.leaseToken ?? globalThis.crypto.randomUUID();
  const model = getWorkModel(target) as unknown as Model<DurableWorkRecord>;

  const filter: Record<string, unknown> = {
    status: { $in: ['Pending', 'Retry'] },
    nextAttemptAt: { $lte: now },
    $expr: { $lt: ['$attemptCount', '$maxAttempts'] },
  };
  if (target === 'operationjobs' && options.jobTypes && options.jobTypes.length > 0) {
    filter.jobType = { $in: [...options.jobTypes] };
  }

  const claimed = await model
    .findOneAndUpdate(
      filter,
      {
        $set: {
          status: 'Processing',
          leaseToken,
          leaseUntil,
        },
        $inc: { attemptCount: 1 },
      },
      {
        sort: { nextAttemptAt: 1, _id: 1 },
        returnDocument: 'after',
      },
    )
    .lean()
    .exec();

  return claimed as T | null;
}

export async function renewWorkLease(
  target: DurableWorkTarget,
  options: {
    id: string | Types.ObjectId;
    leaseToken: string;
    now?: Date;
    leaseDurationMs?: number;
  },
): Promise<{ renewed: boolean; leaseUntil: Date }> {
  const idObj =
    typeof options.id === 'string'
      ? new Types.ObjectId(ObjectIdSchema.parse(options.id))
      : options.id;
  const now = options.now ?? new Date();
  const leaseDurationMs = options.leaseDurationMs ?? DEFAULT_WORK_LEASE_CONFIG.leaseDurationMs;
  const nextLeaseUntil = new Date(now.getTime() + leaseDurationMs);
  const model = getWorkModel(target) as unknown as Model<DurableWorkRecord>;

  const result = await model
    .updateOne(
      {
        _id: idObj,
        status: 'Processing',
        leaseToken: options.leaseToken,
      },
      {
        $set: { leaseUntil: nextLeaseUntil },
      },
    )
    .exec();

  return {
    renewed: result.modifiedCount === 1,
    leaseUntil: nextLeaseUntil,
  };
}

export interface FencedCompletionResult {
  completed: boolean;
  matchedCount: number;
  modifiedCount: number;
}

/**
 * Fenced completion transition guarded by `{ _id, status: 'Processing', leaseToken }`.
 * A stale worker whose lease expired and was reclaimed modifies 0 documents.
 */
export async function completeLeasedWork(
  target: DurableWorkTarget,
  options: {
    id: string | Types.ObjectId;
    leaseToken: string;
    now?: Date;
  },
): Promise<FencedCompletionResult> {
  const idObj =
    typeof options.id === 'string'
      ? new Types.ObjectId(ObjectIdSchema.parse(options.id))
      : options.id;
  const now = options.now ?? new Date();
  const model = getWorkModel(target) as unknown as Model<DurableWorkRecord>;

  const result = await model
    .updateOne(
      {
        _id: idObj,
        status: 'Processing',
        leaseToken: options.leaseToken,
      },
      {
        $set: {
          status: 'Completed',
          processedAt: now,
          leaseToken: null,
          leaseUntil: null,
        },
      },
    )
    .exec();

  return {
    completed: result.modifiedCount === 1,
    matchedCount: result.matchedCount,
    modifiedCount: result.modifiedCount,
  };
}

export async function purgeAccountMessageSecretsFromJob(
  id: string | Types.ObjectId,
): Promise<boolean> {
  const idObj = typeof id === 'string' ? new Types.ObjectId(ObjectIdSchema.parse(id)) : id;
  const result = await OperationJobModel.updateOne(
    {
      _id: idObj,
      jobType: 'AccountMessage',
    },
    {
      $unset: {
        'payload.encryptedMessageCiphertext': '',
        'payload.encryptedMessageKeyId': '',
      },
    },
  ).exec();
  return result.modifiedCount === 1;
}

export interface FailLeasedWorkResult {
  updated: boolean;
  matchedCount: number;
  modifiedCount: number;
  nextStatus?: 'Retry' | 'DeadLetter';
  nextAttemptAt?: Date;
  lastErrorCode: string;
}

/**
 * Fenced failure transition guarded by `{ _id, status: 'Processing', leaseToken }`.
 * Schedules bounded exponential backoff retry (`Retry`) when attempts remain and
 * error is retryable, or moves to `DeadLetter` on permanent failure or exhausted attempts.
 */
export async function failLeasedWork(
  target: DurableWorkTarget,
  options: {
    id: string | Types.ObjectId;
    leaseToken: string;
    errorCode?: string;
    retryable: boolean;
    now?: Date;
    backoffConfig?: Partial<BackoffConfig>;
    jitterFn?: (maxJitterMs: number) => number;
  },
): Promise<FailLeasedWorkResult> {
  const idObj =
    typeof options.id === 'string'
      ? new Types.ObjectId(ObjectIdSchema.parse(options.id))
      : options.id;
  const now = options.now ?? new Date();
  const safeCode = sanitizeSafeErrorCode(options.errorCode);
  const model = getWorkModel(target) as unknown as Model<DurableWorkRecord>;

  const current = await model
    .findOne({
      _id: idObj,
      status: 'Processing',
      leaseToken: options.leaseToken,
    })
    .lean()
    .exec();

  if (!current) {
    return {
      updated: false,
      matchedCount: 0,
      modifiedCount: 0,
      lastErrorCode: safeCode,
    };
  }

  const exhausted = !options.retryable || current.attemptCount >= current.maxAttempts;
  if (exhausted) {
    const result = await model
      .updateOne(
        {
          _id: idObj,
          status: 'Processing',
          leaseToken: options.leaseToken,
        },
        {
          $set: {
            status: 'DeadLetter',
            lastErrorCode: safeCode,
            leaseToken: null,
            leaseUntil: null,
          },
        },
      )
      .exec();

    return {
      updated: result.modifiedCount === 1,
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
      ...(result.modifiedCount === 1 ? { nextStatus: 'DeadLetter' as const } : {}),
      lastErrorCode: safeCode,
    };
  }

  const delayMs = computeBoundedBackoffDelayMs(
    current.attemptCount,
    { ...DEFAULT_BACKOFF_CONFIG, ...options.backoffConfig },
    options.jitterFn,
  );
  const nextAttemptAt = new Date(now.getTime() + delayMs);

  const result = await model
    .updateOne(
      {
        _id: idObj,
        status: 'Processing',
        leaseToken: options.leaseToken,
      },
      {
        $set: {
          status: 'Retry',
          nextAttemptAt,
          lastErrorCode: safeCode,
          leaseToken: null,
          leaseUntil: null,
        },
      },
    )
    .exec();

  return {
    updated: result.modifiedCount === 1,
    matchedCount: result.matchedCount,
    modifiedCount: result.modifiedCount,
    ...(result.modifiedCount === 1 ? { nextStatus: 'Retry' as const, nextAttemptAt } : {}),
    lastErrorCode: safeCode,
  };
}

export interface LeaseRecoveryReport {
  scanned: number;
  recoveredToRetry: number;
  movedToDeadLetter: number;
}

/**
 * Recovers abandoned `Processing` leases whose `leaseUntil <= now`.
 * Uses conditional updates matching `{ _id, status: 'Processing', leaseToken, leaseUntil: { $lte: now } }`
 * so active non-expired or newly claimed leases are never hijacked.
 */
export async function recoverExpiredLeases(
  target: DurableWorkTarget,
  options: {
    now?: Date;
    limit?: number;
    retryImmediately?: boolean;
    backoffConfig?: Partial<BackoffConfig>;
    jitterFn?: (maxJitterMs: number) => number;
  } = {},
): Promise<LeaseRecoveryReport> {
  const now = options.now ?? new Date();
  const limit = Math.max(
    1,
    Math.min(options.limit ?? DEFAULT_WORK_LEASE_CONFIG.recoveryBatchLimit, 500),
  );
  const model = getWorkModel(target) as unknown as Model<DurableWorkRecord>;

  const expiredCandidates = await model
    .find({
      status: 'Processing',
      leaseUntil: { $lte: now },
    })
    .sort({ leaseUntil: 1, _id: 1 })
    .limit(limit)
    .lean()
    .exec();

  let recoveredToRetry = 0;
  let movedToDeadLetter = 0;

  for (const candidate of expiredCandidates) {
    if (candidate.leaseToken === null) {
      continue;
    }

    const exhausted = candidate.attemptCount >= candidate.maxAttempts;
    if (exhausted) {
      const deadResult = await model
        .updateOne(
          {
            _id: candidate._id,
            status: 'Processing',
            leaseToken: candidate.leaseToken,
            leaseUntil: { $lte: now },
          },
          {
            $set: {
              status: 'DeadLetter',
              lastErrorCode: 'LEASE_EXPIRED_MAX_ATTEMPTS',
              leaseToken: null,
              leaseUntil: null,
            },
          },
        )
        .exec();

      if (deadResult.modifiedCount === 1) {
        movedToDeadLetter += 1;
      }
      continue;
    }

    const nextAttemptAt = options.retryImmediately
      ? now
      : new Date(
          now.getTime() +
            computeBoundedBackoffDelayMs(
              candidate.attemptCount,
              options.backoffConfig,
              options.jitterFn,
            ),
        );

    const retryResult = await model
      .updateOne(
        {
          _id: candidate._id,
          status: 'Processing',
          leaseToken: candidate.leaseToken,
          leaseUntil: { $lte: now },
        },
        {
          $set: {
            status: 'Retry',
            nextAttemptAt,
            lastErrorCode: 'LEASE_EXPIRED',
            leaseToken: null,
            leaseUntil: null,
          },
        },
      )
      .exec();

    if (retryResult.modifiedCount === 1) {
      recoveredToRetry += 1;
    }
  }

  return {
    scanned: expiredCandidates.length,
    recoveredToRetry,
    movedToDeadLetter,
  };
}
