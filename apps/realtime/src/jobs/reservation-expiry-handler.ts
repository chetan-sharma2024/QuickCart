import { expireDueReservations, type ReservationExpiryRunReport } from '@quickcart/domain';
import { connectToDatabase } from '@quickcart/persistence';
import type { RealtimeLogger } from '../logger.js';

export interface ReservationExpiryWorkerOptions {
  mongodbUri?: string;
  logger: RealtimeLogger;
  pollIntervalMs?: number;
  batchLimit?: number;
  nowFn?: () => Date;
  shutdownGraceMs?: number;
}

export interface ReservationExpiryWorkerHandle {
  isRunning(): boolean;
  start(): void;
  runOnce(): Promise<ReservationExpiryRunReport>;
  stop(): Promise<void>;
}

/**
 * Periodic worker in `apps/realtime` that releases overdue Stage 07 inventory reservations
 * and cancels unconfirmed `Pending` orders without double-releasing stock across instances.
 */
export function createReservationExpiryWorker(
  options: ReservationExpiryWorkerOptions,
): ReservationExpiryWorkerHandle {
  const pollIntervalMs = Math.max(500, Math.min(options.pollIntervalMs ?? 5_000, 300_000));
  const batchLimit = Math.max(1, Math.min(options.batchLimit ?? 50, 500));
  const nowFn = options.nowFn ?? (() => new Date());
  const shutdownGraceMs = options.shutdownGraceMs ?? 3000;

  let running = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let inFlightSweep: Promise<ReservationExpiryRunReport> | null = null;

  const runTick = async (): Promise<ReservationExpiryRunReport> => {
    if (inFlightSweep) {
      return inFlightSweep;
    }

    const workPromise = (async (): Promise<ReservationExpiryRunReport> => {
      const uri = options.mongodbUri?.trim();
      if (!uri) {
        return { scanned: 0, released: 0, skipped: 0 };
      }
      await connectToDatabase(uri, 2000);
      const report = await expireDueReservations({
        now: nowFn(),
        limit: batchLimit,
      });

      if (report.released > 0) {
        options.logger.info('Released expired order inventory reservations', {
          scanned: report.scanned,
          released: report.released,
          skipped: report.skipped,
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
        options.logger.warn('Reservation expiry sweep failed', {
          reason: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    }, pollIntervalMs);
    pollTimer.unref();

    options.logger.info('Reservation expiry worker started', {
      pollIntervalMs,
      batchLimit,
    });
  };

  const runOnce = async (): Promise<ReservationExpiryRunReport> => runTick();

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

    options.logger.info('Reservation expiry worker stopped');
  };

  return {
    isRunning: () => running,
    start,
    runOnce,
    stop,
  };
}
