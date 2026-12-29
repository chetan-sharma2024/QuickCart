import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import {
  buildErrorEnvelope,
  buildSuccessEnvelope,
  CORRELATION_ID_HEADER,
  parseRealtimeEnv,
  resolveCorrelationId,
  STAGE_10_API_083_ENABLED,
  type ValidatedRealtimeEnv,
} from '@quickcart/contracts';
import {
  checkReadiness,
  getLivenessStatus,
  type ChatServiceStores,
  type CheckReadinessInput,
  type DurableWorkHandlerRegistry,
  type RateLimiter,
  type ReadinessCheckResult,
  type RealtimeAuthStores,
} from '@quickcart/domain';
import type { StripePaymentTransport } from '@quickcart/integrations';
import { disconnectFromDatabase } from '@quickcart/persistence';
import { createAccountMessageJobHandler } from './jobs/account-message-handler.js';
import {
  createDurableWorker,
  type DurableWorkerHandle,
  type DurableWorkerOptions,
} from './jobs/durable-worker.js';
import { createMediaCleanupJobHandler } from './jobs/media-cleanup-handler.js';
import {
  createOfferExpiryWorker,
  type OfferExpiryWorkerHandle,
} from './jobs/offer-expiry-handler.js';
import { createRealtimeOutboxHandler } from './jobs/outbox-handler.js';
import {
  createPaymentsOperationJobHandler,
  createRealtimeStripeGateway,
  createWebhookInboxWorker,
  type WebhookInboxWorkerHandle,
  type WebhookInboxWorkerOptions,
} from './jobs/payments-handler.js';
import {
  createReservationExpiryWorker,
  type ReservationExpiryWorkerHandle,
} from './jobs/reservation-expiry-handler.js';
import { createRetentionOperationJobHandler } from './jobs/retention-handler.js';
import { createRealtimeLogger, type RealtimeLogger } from './logger.js';
import {
  attachSocketRuntime,
  type QuickCartSocketIOServer,
  type SocketRuntimeHandle,
} from './socket-runtime.js';

export interface RealtimeServerOptions {
  rawEnv?: Record<string, string | undefined>;
  requireDatabaseUri?: boolean;
  listenPort?: number;
  checkReady?: (input: CheckReadinessInput) => Promise<ReadinessCheckResult>;
  disconnectDb?: () => Promise<void>;
  enableDurableWorker?: boolean;
  enableWebhookWorker?: boolean;
  stripeGateway?: StripePaymentTransport;
  workerHandlers?: DurableWorkHandlerRegistry;
  workerOptions?: Partial<Omit<DurableWorkerOptions, 'mongodbUri' | 'logger' | 'handlers'>>;
  webhookWorkerOptions?: Partial<
    Omit<WebhookInboxWorkerOptions, 'mongodbUri' | 'logger' | 'gateway'>
  >;
  authStores?: Partial<RealtimeAuthStores>;
  chatStores?: Partial<ChatServiceStores>;
  socketRateLimiter?: RateLimiter;
  nowFn?: () => Date;
  requireOriginHeader?: boolean;
}

export interface RealtimeServerHandle {
  readonly env: ValidatedRealtimeEnv;
  readonly httpServer: http.Server;
  readonly io: QuickCartSocketIOServer;
  readonly socketRuntime: SocketRuntimeHandle;
  readonly logger: RealtimeLogger;
  readonly worker: DurableWorkerHandle | null;
  readonly reservationExpiryWorker: ReservationExpiryWorkerHandle | null;
  readonly offerExpiryWorker: OfferExpiryWorkerHandle | null;
  readonly webhookInboxWorker: WebhookInboxWorkerHandle | null;
  isShuttingDown(): boolean;
  start(): Promise<{ port: number }>;
  shutdown(signal?: string): Promise<void>;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  correlationId: string,
  payload: unknown,
): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(CORRELATION_ID_HEADER, correlationId);
  res.end(JSON.stringify(payload));
}

function extractRequestPathname(req: IncomingMessage): string {
  const rawUrl = req.url ?? '/';
  try {
    return new URL(rawUrl, 'http://localhost').pathname;
  } catch {
    return '/';
  }
}

export function createRealtimeServer(options: RealtimeServerOptions = {}): RealtimeServerHandle {
  const rawEnv = options.rawEnv ?? process.env;
  const env = parseRealtimeEnv(
    rawEnv,
    options.requireDatabaseUri !== undefined
      ? { requireDatabaseUri: options.requireDatabaseUri }
      : undefined,
  );
  const logger = createRealtimeLogger(env.LOG_LEVEL);
  const runReadiness = options.checkReady ?? checkReadiness;
  const runDisconnect = options.disconnectDb ?? disconnectFromDatabase;
  const nowFn = options.nowFn ?? (() => new Date());
  let shuttingDown = false;

  const httpServer = http.createServer((req, res) => {
    const headerValue = req.headers[CORRELATION_ID_HEADER.toLowerCase()];
    const inboundCorrelation = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    const correlationId = resolveCorrelationId(inboundCorrelation);
    const pathname = extractRequestPathname(req);

    if (req.method === 'GET' && pathname === '/health/live') {
      try {
        const status = getLivenessStatus();
        sendJson(res, 200, correlationId, buildSuccessEnvelope(status, correlationId));
      } catch {
        sendJson(
          res,
          503,
          correlationId,
          buildErrorEnvelope('UNAVAILABLE', 'Service process is unavailable.', correlationId),
        );
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/health/ready') {
      if (shuttingDown) {
        sendJson(
          res,
          503,
          correlationId,
          buildErrorEnvelope('NOT_READY', 'Service is shutting down.', correlationId),
        );
        return;
      }

      void runReadiness({
        rawEnv,
        target: 'realtime',
      })
        .then((result) => {
          if (shuttingDown) {
            sendJson(
              res,
              503,
              correlationId,
              buildErrorEnvelope('NOT_READY', 'Service is shutting down.', correlationId),
            );
            return;
          }

          if (result.ready) {
            sendJson(res, 200, correlationId, buildSuccessEnvelope(result.data, correlationId));
            return;
          }

          sendJson(
            res,
            503,
            correlationId,
            buildErrorEnvelope('NOT_READY', result.safeMessage, correlationId),
          );
        })
        .catch(() => {
          sendJson(
            res,
            503,
            correlationId,
            buildErrorEnvelope('NOT_READY', 'Service dependencies are not ready.', correlationId),
          );
        });
      return;
    }

    // API-083 (/internal/broadcast) remains unexposed in Stage 10 unless separated deployment topology requires it.
    sendJson(
      res,
      404,
      correlationId,
      buildErrorEnvelope('NOT_FOUND', 'Route not found.', correlationId),
    );
  });

  const socketRuntime = attachSocketRuntime({
    httpServer,
    env,
    logger,
    authStores: options.authStores,
    chatStores: options.chatStores,
    rateLimiter: options.socketRateLimiter,
    nowFn,
    requireOriginHeader: options.requireOriginHeader,
  });

  const io = socketRuntime.io;
  const outboxHandler = createRealtimeOutboxHandler({
    io,
    logger,
    nowFn,
    authStores: options.authStores,
    heartbeatCutoffSeconds: env.AUTH_HEARTBEAT_CUTOFF_SECONDS,
  });

  const shouldCreateWorker = options.enableDurableWorker ?? Boolean(env.MONGODB_URI);
  const shouldCreateWebhookWorker = options.enableWebhookWorker ?? shouldCreateWorker;

  const stripeGateway =
    shouldCreateWorker || shouldCreateWebhookWorker
      ? (options.stripeGateway ?? createRealtimeStripeGateway(env))
      : null;

  const accountMessageHandler = shouldCreateWorker ? createAccountMessageJobHandler(env) : null;
  const mediaCleanupHandler = shouldCreateWorker ? createMediaCleanupJobHandler(env) : null;
  const retentionHandler = shouldCreateWorker ? createRetentionOperationJobHandler(env) : null;
  const paymentsHandler =
    shouldCreateWorker && stripeGateway
      ? createPaymentsOperationJobHandler(env, { gateway: stripeGateway })
      : null;

  const effectiveHandlers: DurableWorkHandlerRegistry | undefined =
    options.workerHandlers ??
    (accountMessageHandler && mediaCleanupHandler && retentionHandler && paymentsHandler
      ? {
          onOperationJob: async (job, context) => {
            if (job.jobType === 'MediaCleanup') {
              await mediaCleanupHandler(job, context);
              return;
            }
            if (job.jobType === 'Retention') {
              await retentionHandler(job, context);
              return;
            }
            if (
              job.jobType === 'PaymentSessionCreate' ||
              job.jobType === 'PaymentReconcile' ||
              job.jobType === 'RefundSubmit' ||
              job.jobType === 'RefundReconcile'
            ) {
              await paymentsHandler(job, context);
              return;
            }
            await accountMessageHandler(job, context);
          },
          onEventOutbox: outboxHandler,
        }
      : {
          onEventOutbox: outboxHandler,
        });

  const worker = shouldCreateWorker
    ? createDurableWorker({
        mongodbUri: env.MONGODB_URI,
        logger,
        handlers: effectiveHandlers,
        operationJobTypes: options.workerHandlers
          ? undefined
          : [
              'AccountMessage',
              'MediaCleanup',
              'Retention',
              'PaymentSessionCreate',
              'PaymentReconcile',
              'RefundSubmit',
              'RefundReconcile',
            ],
        ...options.workerOptions,
        leaseConfig: {
          pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
          ...options.workerOptions?.leaseConfig,
        },
      })
    : null;

  const reservationExpiryWorker = shouldCreateWorker
    ? createReservationExpiryWorker({
        mongodbUri: env.MONGODB_URI,
        logger,
        pollIntervalMs: env.RESERVATION_EXPIRY_POLL_MS,
        batchLimit: env.RESERVATION_EXPIRY_BATCH_LIMIT,
      })
    : null;

  const offerExpiryWorker = shouldCreateWorker
    ? createOfferExpiryWorker({
        mongodbUri: env.MONGODB_URI,
        logger,
        pollIntervalMs: env.OFFER_EXPIRY_POLL_MS,
        batchLimit: env.OFFER_EXPIRY_BATCH_LIMIT,
      })
    : null;

  const webhookInboxWorker =
    shouldCreateWebhookWorker && stripeGateway
      ? createWebhookInboxWorker({
          mongodbUri: env.MONGODB_URI,
          logger,
          gateway: stripeGateway,
          ...options.webhookWorkerOptions,
        })
      : null;

  const start = async (): Promise<{ port: number }> => {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        httpServer.off('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        httpServer.off('error', onError);
        resolve();
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(options.listenPort ?? env.PORT, '0.0.0.0');
    });

    const address = httpServer.address();
    const boundPort = typeof address === 'object' && address !== null ? address.port : env.PORT;

    socketRuntime.start();

    if (worker) {
      worker.start();
    }
    if (reservationExpiryWorker) {
      reservationExpiryWorker.start();
    }
    if (offerExpiryWorker) {
      offerExpiryWorker.start();
    }
    if (webhookInboxWorker) {
      webhookInboxWorker.start();
    }

    logger.info('QuickCart realtime service started', {
      environment: env.ENVIRONMENT,
      nodeEnv: env.NODE_ENV,
      port: boundPort,
      allowedOriginsCount: env.SOCKET_ALLOWED_ORIGINS.length,
      databaseConfigured: Boolean(env.MONGODB_URI),
      workerActive: Boolean(worker?.isRunning()),
      reservationExpiryWorkerActive: Boolean(reservationExpiryWorker?.isRunning()),
      offerExpiryWorkerActive: Boolean(offerExpiryWorker?.isRunning()),
      webhookInboxWorkerActive: Boolean(webhookInboxWorker?.isRunning()),
      internalBroadcastEnabled: STAGE_10_API_083_ENABLED,
    });

    return { port: boundPort };
  };

  const shutdown = async (signal = 'SIGTERM'): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    logger.info('Shutting down QuickCart realtime service', { signal });

    await socketRuntime.stop();

    if (webhookInboxWorker) {
      await webhookInboxWorker.stop();
    }
    if (offerExpiryWorker) {
      await offerExpiryWorker.stop();
    }
    if (reservationExpiryWorker) {
      await reservationExpiryWorker.stop();
    }
    if (worker) {
      await worker.stop();
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        resolve();
      }, 3000);
      timer.unref();

      void io.close(() => {
        httpServer.close(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    });

    await runDisconnect().catch(() => undefined);
    logger.info('QuickCart realtime service stopped cleanly');
  };

  return {
    env,
    httpServer,
    io,
    socketRuntime,
    logger,
    worker,
    reservationExpiryWorker,
    offerExpiryWorker,
    webhookInboxWorker,
    isShuttingDown: () => shuttingDown,
    start,
    shutdown,
  };
}
