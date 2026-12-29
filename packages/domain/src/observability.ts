import { resolveCorrelationId, type CorrelationId } from '@quickcart/contracts';

export type LogLevel = 'info' | 'warn' | 'error';

const SENSITIVE_META_KEYS = new Set([
  'password',
  'passwordhash',
  'otp',
  'otpcode',
  'plaintextotp',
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
  'nonce',
  'authtag',
  'verifier',
  'authorization',
  'cookie',
  'signature',
  'leasetoken',
  'rawpayload',
  'rawwebhookpayload',
  'payload',
  'phone',
  'contactphone',
  'email',
  'normalizedemail',
  'address',
  'deliveryaddress',
  'street',
  'lat',
  'lng',
  'latitude',
  'longitude',
  'coordinates',
  'messagetext',
  'mongodb_uri',
  'mongouri',
  'stripe_secret_key',
  'apikey',
]);

export function redactSensitiveString(value: string): string {
  return value
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, '[REDACTED_URI]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk|rk|whsec)_(?:test|live)_[A-Za-z0-9]{8,}/g, '[REDACTED_STRIPE_KEY]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]')
    .replace(/\+\d{7,15}\b/g, '[REDACTED_PHONE]');
}

function sanitizeMetaValue(value: unknown, depth = 0): unknown {
  if (depth > 3) {
    return '[TRUNCATED]';
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  ) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveString(value.message).slice(0, 300),
    };
  }
  if (typeof value === 'string') {
    const clean = redactSensitiveString(value);
    return clean.length > 300 ? `${clean.slice(0, 297)}...` : clean;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((entry) => sanitizeMetaValue(entry, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      if (SENSITIVE_META_KEYS.has(key.toLowerCase())) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeMetaValue(entry, depth + 1);
      }
    }
    return out;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'symbol') {
    return value.description ? `Symbol(${value.description})` : 'Symbol()';
  }
  return undefined;
}

export function redactLogMeta(meta?: Record<string, unknown>): Record<string, unknown> {
  if (!meta) {
    return {};
  }
  const sanitized = sanitizeMetaValue(meta, 0);
  return typeof sanitized === 'object' && sanitized !== null && !Array.isArray(sanitized)
    ? (sanitized as Record<string, unknown>)
    : {};
}

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  correlationId: CorrelationId;
  event: string;
  [key: string]: unknown;
}

export interface StructuredLogger {
  info(event: string, meta?: Record<string, unknown>, correlationId?: string): void;
  warn(event: string, meta?: Record<string, unknown>, correlationId?: string): void;
  error(event: string, meta?: Record<string, unknown>, correlationId?: string): void;
}

export function createStructuredLogger(
  service: string,
  options: {
    writeLine?: (level: LogLevel, serialized: string) => void;
    nowFn?: () => Date;
  } = {},
): StructuredLogger {
  const nowFn = options.nowFn ?? (() => new Date());
  const writeLine =
    options.writeLine ??
    ((level: LogLevel, serialized: string) => {
      if (level === 'error') {
        process.stderr.write(`${serialized}\n`);
      } else {
        process.stdout.write(`${serialized}\n`);
      }
    });

  const emit = (
    level: LogLevel,
    event: string,
    meta?: Record<string, unknown>,
    correlationId?: string,
  ) => {
    const rawCid =
      correlationId ??
      (meta && typeof meta['correlationId'] === 'string' ? meta['correlationId'] : undefined);
    const resolvedCid = resolveCorrelationId(rawCid);
    const cleanMeta = redactLogMeta(meta);
    delete cleanMeta['correlationId'];

    const entry: StructuredLogEntry = {
      timestamp: nowFn().toISOString(),
      level,
      service,
      correlationId: resolvedCid,
      event: redactSensitiveString(event),
      ...cleanMeta,
    };
    writeLine(level, JSON.stringify(entry));
  };

  return {
    info: (event, meta, correlationId) => emit('info', event, meta, correlationId),
    warn: (event, meta, correlationId) => emit('warn', event, meta, correlationId),
    error: (event, meta, correlationId) => emit('error', event, meta, correlationId),
  };
}

export interface OperationalMetricsSnapshot {
  httpRequestsTotal: number;
  http5xxTotal: number;
  dbReadinessFailuresTotal: number;
  workerJobsCompletedTotal: number;
  workerJobsFailedTotal: number;
  workerDeadLetterTotal: number;
  outboxDeadLetterTotal: number;
  webhookDeadLetterTotal: number;
  leaseRecoveriesTotal: number;
  recoveryRetriesTotal: number;
  rateLimitedEventsTotal: number;
  lastUpdatedAt: string;
}

export interface OperationalAlertCondition {
  code:
    | 'HIGH_5XX_RATE'
    | 'DEAD_LETTER_BACKLOG'
    | 'STUCK_PROCESSING_LEASE'
    | 'UNMATCHED_PAYMENT_DETECTED'
    | 'FAILED_REFUND_DETECTED'
    | 'FAILED_DELIVERY_CUSTODY_UNRESOLVED'
    | 'READINESS_DEGRADED';
  severity: 'warning' | 'critical';
  message: string;
  observedCount: number;
}

export class InMemoryOperationalMetrics {
  private httpRequestsTotal = 0;
  private http5xxTotal = 0;
  private dbReadinessFailuresTotal = 0;
  private workerJobsCompletedTotal = 0;
  private workerJobsFailedTotal = 0;
  private workerDeadLetterTotal = 0;
  private outboxDeadLetterTotal = 0;
  private webhookDeadLetterTotal = 0;
  private leaseRecoveriesTotal = 0;
  private recoveryRetriesTotal = 0;
  private rateLimitedEventsTotal = 0;
  private lastUpdatedAt = new Date();

  public recordHttpRequest(statusCode: number): void {
    this.httpRequestsTotal += 1;
    if (statusCode >= 500) {
      this.http5xxTotal += 1;
    }
    this.lastUpdatedAt = new Date();
  }

  public recordReadinessFailure(): void {
    this.dbReadinessFailuresTotal += 1;
    this.lastUpdatedAt = new Date();
  }

  public recordWorkerOutcome(
    target: 'job' | 'outbox' | 'webhook',
    outcome: 'Completed' | 'Retry' | 'DeadLetter' | 'StaleLease',
  ): void {
    if (outcome === 'Completed') {
      this.workerJobsCompletedTotal += 1;
    } else if (outcome === 'Retry') {
      this.workerJobsFailedTotal += 1;
    } else if (outcome === 'DeadLetter') {
      this.workerJobsFailedTotal += 1;
      if (target === 'job') this.workerDeadLetterTotal += 1;
      if (target === 'outbox') this.outboxDeadLetterTotal += 1;
      if (target === 'webhook') this.webhookDeadLetterTotal += 1;
    }
    this.lastUpdatedAt = new Date();
  }

  public recordLeaseRecoveries(count: number): void {
    if (count > 0) {
      this.leaseRecoveriesTotal += count;
      this.lastUpdatedAt = new Date();
    }
  }

  public recordRecoveryRetry(): void {
    this.recoveryRetriesTotal += 1;
    this.lastUpdatedAt = new Date();
  }

  public recordRateLimitHit(): void {
    this.rateLimitedEventsTotal += 1;
    this.lastUpdatedAt = new Date();
  }

  public snapshot(): OperationalMetricsSnapshot {
    return {
      httpRequestsTotal: this.httpRequestsTotal,
      http5xxTotal: this.http5xxTotal,
      dbReadinessFailuresTotal: this.dbReadinessFailuresTotal,
      workerJobsCompletedTotal: this.workerJobsCompletedTotal,
      workerJobsFailedTotal: this.workerJobsFailedTotal,
      workerDeadLetterTotal: this.workerDeadLetterTotal,
      outboxDeadLetterTotal: this.outboxDeadLetterTotal,
      webhookDeadLetterTotal: this.webhookDeadLetterTotal,
      leaseRecoveriesTotal: this.leaseRecoveriesTotal,
      recoveryRetriesTotal: this.recoveryRetriesTotal,
      rateLimitedEventsTotal: this.rateLimitedEventsTotal,
      lastUpdatedAt: this.lastUpdatedAt.toISOString(),
    };
  }
}

export const sharedOperationalMetrics = new InMemoryOperationalMetrics();

/**
 * Pure DVG §14 alert threshold evaluator for operator runbooks and reconciliation sweeps.
 * Does NOT send fake external notifications; returns structured threshold conditions.
 */
export function evaluateOperationalAlerts(input: {
  metrics: OperationalMetricsSnapshot;
  deadLetterQueueCount?: number;
  stuckProcessingCount?: number;
  unmatchedPaymentCount?: number;
  failedRefundCount?: number;
  unresolvedCustodyCount?: number;
  readinessHealthy?: boolean;
}): OperationalAlertCondition[] {
  const alerts: OperationalAlertCondition[] = [];

  if (input.readinessHealthy === false || input.metrics.dbReadinessFailuresTotal > 0) {
    alerts.push({
      code: 'READINESS_DEGRADED',
      severity: 'critical',
      message: 'Downstream database or readiness dependency check reported failure.',
      observedCount: Math.max(1, input.metrics.dbReadinessFailuresTotal),
    });
  }

  if (
    input.metrics.httpRequestsTotal >= 20 &&
    input.metrics.http5xxTotal / input.metrics.httpRequestsTotal >= 0.05
  ) {
    alerts.push({
      code: 'HIGH_5XX_RATE',
      severity: 'critical',
      message: 'Server 5xx error ratio exceeded 5% alert threshold.',
      observedCount: input.metrics.http5xxTotal,
    });
  }

  const deadLetters =
    input.deadLetterQueueCount ??
    input.metrics.workerDeadLetterTotal +
      input.metrics.outboxDeadLetterTotal +
      input.metrics.webhookDeadLetterTotal;
  if (deadLetters > 0) {
    alerts.push({
      code: 'DEAD_LETTER_BACKLOG',
      severity: 'warning',
      message: 'One or more jobs, outbox events, or webhooks reached DeadLetter status.',
      observedCount: deadLetters,
    });
  }

  if ((input.stuckProcessingCount ?? 0) > 0) {
    alerts.push({
      code: 'STUCK_PROCESSING_LEASE',
      severity: 'warning',
      message: 'Detected Processing work items with expired leases requiring recovery.',
      observedCount: input.stuckProcessingCount ?? 0,
    });
  }

  if ((input.unmatchedPaymentCount ?? 0) > 0) {
    alerts.push({
      code: 'UNMATCHED_PAYMENT_DETECTED',
      severity: 'critical',
      message: 'Detected settled Paid payment attempts inconsistent with Order.paymentStatus.',
      observedCount: input.unmatchedPaymentCount ?? 0,
    });
  }

  if ((input.failedRefundCount ?? 0) > 0) {
    alerts.push({
      code: 'FAILED_REFUND_DETECTED',
      severity: 'critical',
      message: 'Detected RefundFailed obligations requiring operator investigation or retry.',
      observedCount: input.failedRefundCount ?? 0,
    });
  }

  if ((input.unresolvedCustodyCount ?? 0) > 0) {
    alerts.push({
      code: 'FAILED_DELIVERY_CUSTODY_UNRESOLVED',
      severity: 'warning',
      message: 'Detected DeliveryFailed orders with Held courier custody awaiting resolution.',
      observedCount: input.unresolvedCustodyCount ?? 0,
    });
  }

  return alerts;
}
