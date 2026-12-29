import {
  DEFAULT_BACKOFF_CONFIG,
  DEFAULT_WORK_LEASE_CONFIG,
  type BackoffConfig,
  type WorkLeaseConfig,
} from '@quickcart/contracts';
import {
  processNextEventOutbox,
  processNextOperationJob,
  runDurableLeaseRecoverySweep,
  type DurableWorkHandlerRegistry,
} from '@quickcart/domain';
import { connectToDatabase } from '@quickcart/persistence';
import type { RealtimeLogger } from '../logger.js';

export interface DurableWorkerOptions {
  mongodbUri?: string;
  logger: RealtimeLogger;
  handlers?: DurableWorkHandlerRegistry;
  operationJobTypes?: readonly string[];
  leaseConfig?: Partial<WorkLeaseConfig>;
  backoffConfig?: Partial<BackoffConfig>;
  nowFn?: () => Date;
  jitterFn?: (maxJitterMs: number) => number;
  shutdownGraceMs?: number;
  maxItemsPerTick?: number;
  enableLeaseRecovery?: boolean;
}

export interface DurableWorkerTickSummary {
  operationJobsProcessed: number;
  eventOutboxProcessed: number;
  recoveredOperationJobs: number;
  recoveredEventOutbox: number;
}

export interface DurableWorkerHandle {
  isRunning(): boolean;
  start(): void;
  runOnce(): Promise<DurableWorkerTickSummary>;
  stop(): Promise<void>;
}

/**
 * Stage 02/03 persistent worker lifecycle embedded in `apps/realtime`.
 *
 * - Never claims or completes OperationJob / EventOutbox work unless an explicit
 *   handler is registered (prevents falsely marking unimplemented payment/media/
 *   socket tasks completed in production).
 * - Waits for in-flight ticks to finish on shutdown before MongoDB disconnects.
 */
export function createDurableWorker(options: DurableWorkerOptions): DurableWorkerHandle {
  const leaseCfg: WorkLeaseConfig = {
    ...DEFAULT_WORK_LEASE_CONFIG,
    ...options.leaseConfig,
  };
  const backoffCfg: BackoffConfig = {
    ...DEFAULT_BACKOFF_CONFIG,
    ...options.backoffConfig,
  };
  const nowFn = options.nowFn ?? (() => new Date());
  const shutdownGraceMs = options.shutdownGraceMs ?? 3000;
  const maxItemsPerTick = Math.max(1, Math.min(options.maxItemsPerTick ?? 10, 100));
  const enableLeaseRecovery = options.enableLeaseRecovery ?? true;

  let running = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let recoveryTimer: ReturnType<typeof setInterval> | null = null;
  let inFlightTick: Promise<DurableWorkerTickSummary> | null = null;

  const ensureConnected = async (): Promise<boolean> => {
    const uri = options.mongodbUri?.trim();
    if (!uri) {
      return false;
    }
    await connectToDatabase(uri, 2000);
    return true;
  };

  const executeTick = async (includeRecovery: boolean): Promise<DurableWorkerTickSummary> => {
    const summary: DurableWorkerTickSummary = {
      operationJobsProcessed: 0,
      eventOutboxProcessed: 0,
      recoveredOperationJobs: 0,
      recoveredEventOutbox: 0,
    };

    const connected = await ensureConnected();
    if (!connected) {
      return summary;
    }

    if (includeRecovery && enableLeaseRecovery) {
      const recovery = await runDurableLeaseRecoverySweep({
        now: nowFn(),
        limit: leaseCfg.recoveryBatchLimit,
        backoffConfig: backoffCfg,
        ...(options.jitterFn ? { jitterFn: options.jitterFn } : {}),
      });
      summary.recoveredOperationJobs =
        recovery.operationJobs.recoveredToRetry + recovery.operationJobs.movedToDeadLetter;
      summary.recoveredEventOutbox =
        recovery.eventOutbox.recoveredToRetry + recovery.eventOutbox.movedToDeadLetter;
    }

    if (options.handlers?.onOperationJob) {
      for (let i = 0; i < maxItemsPerTick; i++) {
        if (!running && pollTimer !== null) {
          break;
        }
        const result = await processNextOperationJob({
          handler: options.handlers.onOperationJob,
          ...(options.operationJobTypes ? { operationJobTypes: options.operationJobTypes } : {}),
          nowFn,
          leaseConfig: leaseCfg,
          backoffConfig: backoffCfg,
          ...(options.jitterFn ? { jitterFn: options.jitterFn } : {}),
        });
        if (!result.processed) {
          break;
        }
        summary.operationJobsProcessed += 1;
      }
    }

    if (options.handlers?.onEventOutbox) {
      for (let i = 0; i < maxItemsPerTick; i++) {
        if (!running && pollTimer !== null) {
          break;
        }
        const result = await processNextEventOutbox({
          handler: options.handlers.onEventOutbox,
          nowFn,
          leaseConfig: leaseCfg,
          backoffConfig: backoffCfg,
          ...(options.jitterFn ? { jitterFn: options.jitterFn } : {}),
        });
        if (!result.processed) {
          break;
        }
        summary.eventOutboxProcessed += 1;
      }
    }

    return summary;
  };

  const runTickGuarded = async (includeRecovery: boolean): Promise<DurableWorkerTickSummary> => {
    if (inFlightTick) {
      return inFlightTick;
    }

    const workPromise = executeTick(includeRecovery).finally(() => {
      inFlightTick = null;
    });
    inFlightTick = workPromise;
    return workPromise;
  };

  const start = (): void => {
    if (running) {
      return;
    }
    running = true;

    const hasHandlers = Boolean(
      options.handlers?.onOperationJob || options.handlers?.onEventOutbox,
    );
    if (!hasHandlers && !enableLeaseRecovery) {
      options.logger.info('Durable worker idle: no job handlers registered');
      return;
    }

    if (hasHandlers) {
      pollTimer = setInterval(() => {
        if (!running) {
          return;
        }
        void runTickGuarded(false).catch((error: unknown) => {
          options.logger.warn('Durable worker poll tick failed', {
            reason: error instanceof Error ? error.name : 'UnknownError',
          });
        });
      }, leaseCfg.pollIntervalMs);
      pollTimer.unref();
    }

    if (enableLeaseRecovery) {
      recoveryTimer = setInterval(() => {
        if (!running) {
          return;
        }
        void runTickGuarded(true).catch((error: unknown) => {
          options.logger.warn('Durable worker lease recovery sweep failed', {
            reason: error instanceof Error ? error.name : 'UnknownError',
          });
        });
      }, leaseCfg.recoveryIntervalMs);
      recoveryTimer.unref();
    }

    options.logger.info('Durable worker lifecycle started', {
      hasOperationJobHandler: Boolean(options.handlers?.onOperationJob),
      hasEventOutboxHandler: Boolean(options.handlers?.onEventOutbox),
      enableLeaseRecovery,
    });
  };

  const runOnce = async (): Promise<DurableWorkerTickSummary> => {
    return runTickGuarded(true);
  };

  const stop = async (): Promise<void> => {
    if (!running && pollTimer === null && recoveryTimer === null && inFlightTick === null) {
      return;
    }
    running = false;

    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (recoveryTimer !== null) {
      clearInterval(recoveryTimer);
      recoveryTimer = null;
    }

    if (inFlightTick) {
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        inFlightTick.catch(() => undefined),
        new Promise<void>((resolve) => {
          graceTimer = setTimeout(resolve, shutdownGraceMs);
          graceTimer.unref();
        }),
      ]);
      if (graceTimer !== undefined) {
        clearTimeout(graceTimer);
      }
    }

    options.logger.info('Durable worker lifecycle stopped');
  };

  return {
    isRunning: () => running,
    start,
    runOnce,
    stop,
  };
}
