import {
  DEFAULT_BACKOFF_CONFIG,
  DEFAULT_WORK_LEASE_CONFIG,
  resolveCorrelationId,
  type BackoffConfig,
  type ValidatedRealtimeEnv,
  type WorkLeaseConfig,
} from '@quickcart/contracts';
import {
  WorkExecutionError,
  processNextWebhookEvent,
  runPaymentReconcileJob,
  runPaymentSessionCreateJob,
  runRefundReconcileJob,
  runRefundSubmitJob,
  runWebhookLeaseRecoverySweep,
  withPeriodicLeaseRenewal,
  type OperationJobHandler,
} from '@quickcart/domain';
import { createStripePaymentGateway, type StripePaymentTransport } from '@quickcart/integrations';
import { connectToDatabase } from '@quickcart/persistence';
import type { RealtimeLogger } from '../logger.js';

function readPayloadString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function readPayloadNumber(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function createRealtimeStripeGateway(
  env: Pick<
    ValidatedRealtimeEnv,
    'ENVIRONMENT' | 'STRIPE_SECRET_KEY' | 'STRIPE_API_VERSION' | 'STRIPE_LIVE_MODE_APPROVED'
  >,
): StripePaymentTransport {
  const requireTestMode = !(
    env.ENVIRONMENT === 'production' && env.STRIPE_LIVE_MODE_APPROVED === true
  );
  return createStripePaymentGateway({
    ...(env.STRIPE_SECRET_KEY ? { stripeSecretKey: env.STRIPE_SECRET_KEY } : {}),
    apiVersion: env.STRIPE_API_VERSION,
    requireTestMode,
  });
}

export function createPaymentsOperationJobHandler(
  env: Pick<
    ValidatedRealtimeEnv,
    | 'APP_ORIGIN'
    | 'ENVIRONMENT'
    | 'STRIPE_SECRET_KEY'
    | 'STRIPE_API_VERSION'
    | 'STRIPE_LIVE_MODE_APPROVED'
  >,
  options: {
    gateway?: StripePaymentTransport;
  } = {},
): OperationJobHandler {
  const gateway = options.gateway ?? createRealtimeStripeGateway(env);

  return async (job, context) => {
    const payload = job.payload ?? {};
    const correlationId = resolveCorrelationId(`job-${job._id.toHexString()}`);

    switch (job.jobType) {
      case 'PaymentSessionCreate': {
        const paymentAttemptId = readPayloadString(payload, 'paymentAttemptId');
        if (!paymentAttemptId) {
          throw new WorkExecutionError(
            'PaymentSessionCreate job missing paymentAttemptId',
            'INVALID_JOB_PAYLOAD',
            false,
          );
        }
        await withPeriodicLeaseRenewal(context, 10_000, () =>
          runPaymentSessionCreateJob({
            paymentAttemptId,
            appOrigin: env.APP_ORIGIN,
            gateway,
          }),
        );
        return;
      }
      case 'PaymentReconcile': {
        const paymentAttemptId = readPayloadString(payload, 'paymentAttemptId');
        if (!paymentAttemptId) {
          throw new WorkExecutionError(
            'PaymentReconcile job missing paymentAttemptId',
            'INVALID_JOB_PAYLOAD',
            false,
          );
        }
        const stripeSessionId = readPayloadString(payload, 'stripeSessionId');
        const stripePaymentIntentId = readPayloadString(payload, 'stripePaymentIntentId');
        await withPeriodicLeaseRenewal(context, 10_000, () =>
          runPaymentReconcileJob({
            paymentAttemptId,
            ...(stripeSessionId ? { stripeSessionId } : {}),
            ...(stripePaymentIntentId ? { stripePaymentIntentId } : {}),
            gateway,
            correlationId,
          }),
        );
        return;
      }
      case 'RefundSubmit': {
        const refundId = readPayloadString(payload, 'refundId');
        if (!refundId) {
          throw new WorkExecutionError(
            'RefundSubmit job missing refundId',
            'INVALID_JOB_PAYLOAD',
            false,
          );
        }
        const providerOperationVersion = readPayloadNumber(payload, 'providerOperationVersion');
        await withPeriodicLeaseRenewal(context, 10_000, () =>
          runRefundSubmitJob({
            refundId,
            ...(providerOperationVersion !== undefined ? { providerOperationVersion } : {}),
            gateway,
            correlationId,
          }),
        );
        return;
      }
      case 'RefundReconcile': {
        const refundId = readPayloadString(payload, 'refundId');
        if (!refundId) {
          throw new WorkExecutionError(
            'RefundReconcile job missing refundId',
            'INVALID_JOB_PAYLOAD',
            false,
          );
        }
        const stripeRefundId = readPayloadString(payload, 'stripeRefundId');
        await withPeriodicLeaseRenewal(context, 10_000, () =>
          runRefundReconcileJob({
            refundId,
            ...(stripeRefundId ? { stripeRefundId } : {}),
            gateway,
            correlationId,
          }),
        );
        return;
      }
      default: {
        throw new WorkExecutionError(
          `Unsupported OperationJob type "${job.jobType}" for payments handler`,
          'UNSUPPORTED_JOB_TYPE',
          false,
        );
      }
    }
  };
}

export interface WebhookInboxWorkerOptions {
  mongodbUri?: string;
  logger: RealtimeLogger;
  gateway: StripePaymentTransport;
  leaseConfig?: Partial<WorkLeaseConfig>;
  backoffConfig?: Partial<BackoffConfig>;
  nowFn?: () => Date;
  jitterFn?: (maxJitterMs: number) => number;
  shutdownGraceMs?: number;
  maxItemsPerTick?: number;
  enableLeaseRecovery?: boolean;
}

export interface WebhookInboxTickSummary {
  webhooksProcessed: number;
  recoveredWebhooks: number;
}

export interface WebhookInboxWorkerHandle {
  isRunning(): boolean;
  start(): void;
  runOnce(): Promise<WebhookInboxTickSummary>;
  stop(): Promise<void>;
}

/**
 * Stage 08 durable WebhookEvent inbox worker in `apps/realtime`.
 * Polls leased Stripe webhook events, verifies provider state / triggers stock commit
 * or automatic excess/late refunds, and recovers crashed worker leases safely.
 */
export function createWebhookInboxWorker(
  options: WebhookInboxWorkerOptions,
): WebhookInboxWorkerHandle {
  const leaseCfg: WorkLeaseConfig = {
    ...DEFAULT_WORK_LEASE_CONFIG,
    ...options.leaseConfig,
  };
  const _backoffCfg: BackoffConfig = {
    ...DEFAULT_BACKOFF_CONFIG,
    ...options.backoffConfig,
  };
  void _backoffCfg;
  const nowFn = options.nowFn ?? (() => new Date());
  const shutdownGraceMs = options.shutdownGraceMs ?? 3000;
  const maxItemsPerTick = Math.max(1, Math.min(options.maxItemsPerTick ?? 20, 100));
  const enableLeaseRecovery = options.enableLeaseRecovery ?? true;

  let running = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let recoveryTimer: ReturnType<typeof setInterval> | null = null;
  let inFlightTick: Promise<WebhookInboxTickSummary> | null = null;

  const ensureConnected = async (): Promise<boolean> => {
    const uri = options.mongodbUri?.trim();
    if (!uri) {
      return false;
    }
    await connectToDatabase(uri, 2000);
    return true;
  };

  const executeTick = async (includeRecovery: boolean): Promise<WebhookInboxTickSummary> => {
    const summary: WebhookInboxTickSummary = {
      webhooksProcessed: 0,
      recoveredWebhooks: 0,
    };

    const connected = await ensureConnected();
    if (!connected) {
      return summary;
    }

    if (includeRecovery && enableLeaseRecovery) {
      const recovery = await runWebhookLeaseRecoverySweep({
        now: nowFn(),
        limit: leaseCfg.recoveryBatchLimit,
      });
      summary.recoveredWebhooks = recovery.recoveredToRetry + recovery.movedToDeadLetter;
    }

    for (let i = 0; i < maxItemsPerTick; i++) {
      if (!running && pollTimer !== null) {
        break;
      }
      const res = await processNextWebhookEvent({
        gateway: options.gateway,
        nowFn,
        leaseDurationMs: leaseCfg.leaseDurationMs,
      });
      if (!res.processed) {
        break;
      }
      summary.webhooksProcessed += 1;
    }

    return summary;
  };

  const runTickGuarded = async (includeRecovery: boolean): Promise<WebhookInboxTickSummary> => {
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

    pollTimer = setInterval(() => {
      if (!running) {
        return;
      }
      void runTickGuarded(false).catch((error: unknown) => {
        options.logger.warn('Webhook inbox poll tick failed', {
          reason: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    }, leaseCfg.pollIntervalMs);
    pollTimer.unref();

    if (enableLeaseRecovery) {
      recoveryTimer = setInterval(() => {
        if (!running) {
          return;
        }
        void runTickGuarded(true).catch((error: unknown) => {
          options.logger.warn('Webhook inbox lease recovery sweep failed', {
            reason: error instanceof Error ? error.name : 'UnknownError',
          });
        });
      }, leaseCfg.recoveryIntervalMs);
      recoveryTimer.unref();
    }

    options.logger.info('Stripe webhook inbox worker started', {
      pollIntervalMs: leaseCfg.pollIntervalMs,
      enableLeaseRecovery,
    });
  };

  const runOnce = async (): Promise<WebhookInboxTickSummary> => runTickGuarded(true);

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

    options.logger.info('Stripe webhook inbox worker stopped');
  };

  return {
    isRunning: () => running,
    start,
    runOnce,
    stop,
  };
}
