import { resolveCorrelationId } from '@quickcart/contracts';
import { expireDueDeliveryOffers, type OfferExpiryRunReport } from '@quickcart/domain';
import { connectToDatabase } from '@quickcart/persistence';
import type { RealtimeLogger } from '../logger.js';

export interface OfferExpiryWorkerOptions {
  mongodbUri?: string;
  logger: RealtimeLogger;
  pollIntervalMs?: number;
  batchLimit?: number;
  nowFn?: () => Date;
  shutdownGraceMs?: number;
}

export interface OfferExpiryWorkerHandle {
  isRunning(): boolean;
  start(): void;
  runOnce(): Promise<OfferExpiryRunReport>;
  stop(): Promise<void>;
}

/**
 * Periodic worker in `apps/realtime` that expires overdue Stage 11 `Open` DeliveryAssignment
 * offers and releases Order.currentAssignmentId cleanly for subsequent redispatch.
 */
export function createOfferExpiryWorker(
  options: OfferExpiryWorkerOptions,
): OfferExpiryWorkerHandle {
  const pollIntervalMs = Math.max(500, Math.min(options.pollIntervalMs ?? 5_000, 300_000));
  const batchLimit = Math.max(1, Math.min(options.batchLimit ?? 50, 500));
  const nowFn = options.nowFn ?? (() => new Date());
  const shutdownGraceMs = options.shutdownGraceMs ?? 3000;

  let running = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let inFlightSweep: Promise<OfferExpiryRunReport> | null = null;

  const runTick = async (): Promise<OfferExpiryRunReport> => {
    if (inFlightSweep) {
      return inFlightSweep;
    }

    const workPromise = (async (): Promise<OfferExpiryRunReport> => {
      const uri = options.mongodbUri?.trim();
      if (!uri) {
        return { scanned: 0, expiredCount: 0, skippedCount: 0, expiredAssignmentIds: [] };
      }
      await connectToDatabase(uri, 2000);
      const report = await expireDueDeliveryOffers({
        now: nowFn(),
        batchLimit,
        correlationId: resolveCorrelationId(undefined),
      });

      if (report.expiredCount > 0) {
        options.logger.info('Expired overdue delivery assignment offers', {
          scanned: report.scanned,
          expiredCount: report.expiredCount,
          skippedCount: report.skippedCount,
        });
      }
      return report;
    })().finally(() => {
      inFlightSweep = null;
    });

    inFlightSweep = workPromise;
    return workPromise;
  };

  const start = (): void => {
    if (running) {
      return;
    }
    running = true;

    pollTimer = setInterval(() => {
      if (!running) {
        return;
      }
      void runTick().catch((error: unknown) => {
        options.logger.warn('Delivery offer expiry sweep failed', {
          reason: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    }, pollIntervalMs);
    pollTimer.unref();

    options.logger.info('Offer expiry worker started', {
      pollIntervalMs,
      batchLimit,
    });
  };

  const runOnce = async (): Promise<OfferExpiryRunReport> => runTick();

  const stop = async (): Promise<void> => {
    if (!running && pollTimer === null && inFlightSweep === null) {
      return;
    }
    running = false;

    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }

    if (inFlightSweep) {
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        inFlightSweep.catch(() => undefined),
        new Promise<void>((resolve) => {
          graceTimer = setTimeout(resolve, shutdownGraceMs);
          graceTimer.unref();
        }),
      ]);
      if (graceTimer !== undefined) {
        clearTimeout(graceTimer);
      }
    }

    options.logger.info('Offer expiry worker stopped');
  };

  return {
    isRunning: () => running,
    start,
    runOnce,
    stop,
  };
}
