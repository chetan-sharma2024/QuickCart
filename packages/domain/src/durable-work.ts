import type { Types } from 'mongoose';
import {
  DEFAULT_BACKOFF_CONFIG,
  DEFAULT_WORK_LEASE_CONFIG,
  type BackoffConfig,
  type WorkLeaseConfig,
} from '@quickcart/contracts';
import {
  claimNextDueWork,
  completeLeasedWork,
  computeBoundedBackoffDelayMs,
  failLeasedWork,
  recoverExpiredLeases,
  renewWorkLease,
  sanitizeSafeErrorCode,
  type EventOutboxAttrs,
  type LeaseRecoveryReport,
  type OperationJobAttrs,
} from '@quickcart/persistence';
import { sharedOperationalMetrics } from './observability.js';

export { computeBoundedBackoffDelayMs, sanitizeSafeErrorCode };

export class WorkExecutionError extends Error {
  public readonly safeErrorCode: string;
  public readonly retryable: boolean;

  public constructor(message: string, safeErrorCode: string, retryable: boolean) {
    super(message);
    this.name = 'WorkExecutionError';
    this.safeErrorCode = sanitizeSafeErrorCode(safeErrorCode);
    this.retryable = retryable;
  }
}

export interface LeasedWorkExecutionContext {
  leaseToken: string;
  attemptCount: number;
  maxAttempts: number;
  renewLease: () => Promise<boolean>;
}

export type OperationJobHandler = (
  job: OperationJobAttrs & { _id: Types.ObjectId },
  context: LeasedWorkExecutionContext,
) => Promise<void>;

export type EventOutboxHandler = (
  event: EventOutboxAttrs & { _id: Types.ObjectId },
  context: LeasedWorkExecutionContext,
) => Promise<void>;

export interface DurableWorkHandlerRegistry {
  onOperationJob?: OperationJobHandler;
  onEventOutbox?: EventOutboxHandler;
}

export interface ProcessOneWorkResult {
  processed: boolean;
  outcome?: 'Completed' | 'Retry' | 'DeadLetter' | 'StaleLease';
  id?: string;
  attemptCount?: number;
  lastErrorCode?: string;
}

/**
 * Periodically renews a leased worker lock while a long-running external I/O handler executes.
 * Interval is clamped to >= 100ms and automatically stopped when the handler settles.
 */
export async function withPeriodicLeaseRenewal<T>(
  context: Pick<LeasedWorkExecutionContext, 'renewLease'>,
  intervalMs: number,
  fn: () => Promise<T>,
): Promise<T> {
  const safeIntervalMs = Math.max(100, Math.floor(intervalMs));
  let active = true;
  let renewing = false;

  const timer = setInterval(() => {
    if (!active || renewing) {
      return;
    }
    renewing = true;
    void context
      .renewLease()
      .then((renewed) => {
        if (!renewed) {
          active = false;
        }
      })
      .catch(() => undefined)
      .finally(() => {
        renewing = false;
      });
  }, safeIntervalMs);
  timer.unref();

  try {
    return await fn();
  } finally {
    active = false;
    clearInterval(timer);
  }
}

function classifyHandlerError(error: unknown): { safeErrorCode: string; retryable: boolean } {
  if (error instanceof WorkExecutionError) {
    return {
      safeErrorCode: error.safeErrorCode,
      retryable: error.retryable,
    };
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as { safeErrorCode?: unknown; code?: unknown; retryable?: unknown };
    const rawCode =
      typeof record.safeErrorCode === 'string'
        ? record.safeErrorCode
        : typeof record.code === 'string'
          ? record.code
          : 'HANDLER_FAILED';
    const retryable = typeof record.retryable === 'boolean' ? record.retryable : true;
    return {
      safeErrorCode: sanitizeSafeErrorCode(rawCode),
      retryable,
    };
  }
  return {
    safeErrorCode: 'HANDLER_FAILED',
    retryable: true,
  };
}

/**
 * Atomically claims one due OperationJob, invokes the handler OUTSIDE any DB
 * transaction, and commits a fenced Completed / Retry / DeadLetter update.
 * Never claims work if no handler is registered (prevents false production acks).
 */
export async function processNextOperationJob(options: {
  handler?: OperationJobHandler;
  operationJobTypes?: readonly string[];
  nowFn?: () => Date;
  leaseConfig?: Partial<WorkLeaseConfig>;
  backoffConfig?: Partial<BackoffConfig>;
  jitterFn?: (maxJitterMs: number) => number;
  leaseToken?: string;
}): Promise<ProcessOneWorkResult> {
  if (!options.handler) {
    return { processed: false };
  }

  const nowFn = options.nowFn ?? (() => new Date());
  const leaseCfg: WorkLeaseConfig = { ...DEFAULT_WORK_LEASE_CONFIG, ...options.leaseConfig };
  const backoffCfg: BackoffConfig = { ...DEFAULT_BACKOFF_CONFIG, ...options.backoffConfig };

  const claimNow = nowFn();
  const claimed = await claimNextDueWork<OperationJobAttrs & { _id: Types.ObjectId }>(
    'operationjobs',
    {
      now: claimNow,
      leaseDurationMs: leaseCfg.leaseDurationMs,
      ...(options.leaseToken ? { leaseToken: options.leaseToken } : {}),
      ...(options.operationJobTypes ? { jobTypes: options.operationJobTypes } : {}),
    },
  );

  if (!claimed || !claimed.leaseToken) {
    return { processed: false };
  }

  const leaseToken = claimed.leaseToken;
  const context: LeasedWorkExecutionContext = {
    leaseToken,
    attemptCount: claimed.attemptCount,
    maxAttempts: claimed.maxAttempts,
    renewLease: async () => {
      const renewal = await renewWorkLease('operationjobs', {
        id: claimed._id,
        leaseToken,
        now: nowFn(),
        leaseDurationMs: leaseCfg.leaseDurationMs,
      });
      return renewal.renewed;
    },
  };

  try {
    await options.handler(claimed, context);
    const completion = await completeLeasedWork('operationjobs', {
      id: claimed._id,
      leaseToken,
      now: nowFn(),
    });
    const outcome: ProcessOneWorkResult['outcome'] = completion.completed
      ? 'Completed'
      : 'StaleLease';
    sharedOperationalMetrics.recordWorkerOutcome('job', outcome);
    return {
      processed: true,
      outcome,
      id: claimed._id.toHexString(),
      attemptCount: claimed.attemptCount,
    };
  } catch (error: unknown) {
    const classified = classifyHandlerError(error);
    const failure = await failLeasedWork('operationjobs', {
      id: claimed._id,
      leaseToken,
      errorCode: classified.safeErrorCode,
      retryable: classified.retryable,
      now: nowFn(),
      backoffConfig: backoffCfg,
      ...(options.jitterFn ? { jitterFn: options.jitterFn } : {}),
    });
    const outcome: ProcessOneWorkResult['outcome'] = failure.updated
      ? (failure.nextStatus ?? 'Retry')
      : 'StaleLease';
    sharedOperationalMetrics.recordWorkerOutcome('job', outcome);
    return {
      processed: true,
      outcome,
      id: claimed._id.toHexString(),
      attemptCount: claimed.attemptCount,
      lastErrorCode: failure.lastErrorCode,
    };
  }
}

/**
 * Atomically claims one due EventOutbox record, invokes the handler OUTSIDE any
 * DB transaction, and commits a fenced Completed / Retry / DeadLetter update.
 */
export async function processNextEventOutbox(options: {
  handler?: EventOutboxHandler;
  nowFn?: () => Date;
  leaseConfig?: Partial<WorkLeaseConfig>;
  backoffConfig?: Partial<BackoffConfig>;
  jitterFn?: (maxJitterMs: number) => number;
  leaseToken?: string;
}): Promise<ProcessOneWorkResult> {
  if (!options.handler) {
    return { processed: false };
  }

  const nowFn = options.nowFn ?? (() => new Date());
  const leaseCfg: WorkLeaseConfig = { ...DEFAULT_WORK_LEASE_CONFIG, ...options.leaseConfig };
  const backoffCfg: BackoffConfig = { ...DEFAULT_BACKOFF_CONFIG, ...options.backoffConfig };

  const claimNow = nowFn();
  const claimed = await claimNextDueWork<EventOutboxAttrs & { _id: Types.ObjectId }>(
    'eventoutboxes',
    {
      now: claimNow,
      leaseDurationMs: leaseCfg.leaseDurationMs,
      ...(options.leaseToken ? { leaseToken: options.leaseToken } : {}),
    },
  );

  if (!claimed || !claimed.leaseToken) {
    return { processed: false };
  }

  const leaseToken = claimed.leaseToken;
  const context: LeasedWorkExecutionContext = {
    leaseToken,
    attemptCount: claimed.attemptCount,
    maxAttempts: claimed.maxAttempts,
    renewLease: async () => {
      const renewal = await renewWorkLease('eventoutboxes', {
        id: claimed._id,
        leaseToken,
        now: nowFn(),
        leaseDurationMs: leaseCfg.leaseDurationMs,
      });
      return renewal.renewed;
    },
  };

  try {
    await options.handler(claimed, context);
    const completion = await completeLeasedWork('eventoutboxes', {
      id: claimed._id,
      leaseToken,
      now: nowFn(),
    });
    const outcome: ProcessOneWorkResult['outcome'] = completion.completed
      ? 'Completed'
      : 'StaleLease';
    sharedOperationalMetrics.recordWorkerOutcome('outbox', outcome);
    return {
      processed: true,
      outcome,
      id: claimed._id.toHexString(),
      attemptCount: claimed.attemptCount,
    };
  } catch (error: unknown) {
    const classified = classifyHandlerError(error);
    const failure = await failLeasedWork('eventoutboxes', {
      id: claimed._id,
      leaseToken,
      errorCode: classified.safeErrorCode,
      retryable: classified.retryable,
      now: nowFn(),
      backoffConfig: backoffCfg,
      ...(options.jitterFn ? { jitterFn: options.jitterFn } : {}),
    });
    const outcome: ProcessOneWorkResult['outcome'] = failure.updated
      ? (failure.nextStatus ?? 'Retry')
      : 'StaleLease';
    sharedOperationalMetrics.recordWorkerOutcome('outbox', outcome);
    return {
      processed: true,
      outcome,
      id: claimed._id.toHexString(),
      attemptCount: claimed.attemptCount,
      lastErrorCode: failure.lastErrorCode,
    };
  }
}

export async function runDurableLeaseRecoverySweep(
  options: {
    now?: Date;
    limit?: number;
    retryImmediately?: boolean;
    backoffConfig?: Partial<BackoffConfig>;
    jitterFn?: (maxJitterMs: number) => number;
  } = {},
): Promise<{
  operationJobs: LeaseRecoveryReport;
  eventOutbox: LeaseRecoveryReport;
}> {
  const operationJobs = await recoverExpiredLeases('operationjobs', options);
  const eventOutbox = await recoverExpiredLeases('eventoutboxes', options);
  sharedOperationalMetrics.recordLeaseRecoveries(
    operationJobs.recoveredToRetry +
      operationJobs.movedToDeadLetter +
      eventOutbox.recoveredToRetry +
      eventOutbox.movedToDeadLetter,
  );
  return { operationJobs, eventOutbox };
}
