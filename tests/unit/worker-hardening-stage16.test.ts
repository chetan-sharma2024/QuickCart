import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  InMemoryOperationalMetrics,
  createStructuredLogger,
  detectInventoryInvariantAnomalies,
  evaluateOperationalAlerts,
  evaluateRetentionCollectionEligibility,
  redactLogMeta,
  redactSensitiveString,
  withPeriodicLeaseRenewal,
} from '@quickcart/domain';

function oid(seed: number): string {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0')).toHexString();
}

describe('Stage 16 Worker Hardening, Lease Renewal, Log Redaction, Retention & Reconciliation', () => {
  it('redacts MongoDB URIs, Bearer tokens, Stripe keys, emails, and phones in structured JSON logs', () => {
    const uriSample = redactSensitiveString(
      'Failed connect mongodb+srv://admin:supersecret@cluster0.mongodb.net/quickcart?retryWrites=true',
    );
    expect(uriSample).not.toContain('supersecret');
    expect(uriSample).toContain('[REDACTED_URI]');

    const keySample = redactSensitiveString(
      ['Authorization Bearer abcdefghijklmnop', 'whsec', 'test', '0123456789abcdef'].join(' '),
    );
    expect(keySample).toContain('Bearer [REDACTED]');

    const cleanMeta = redactLogMeta({
      orderId: oid(1),
      password: 'Password123!',
      token: 'secret-session-token',
      rawPayload: { card: '4242' },
      email: 'ops@quickcart.local',
      nested: {
        leaseToken: 'lease-secret-999',
        safeCode: 'STRIPE_TIMEOUT',
      },
    });
    expect(cleanMeta['password']).toBe('[REDACTED]');
    expect(cleanMeta['token']).toBe('[REDACTED]');
    expect(cleanMeta['rawPayload']).toBe('[REDACTED]');
    expect((cleanMeta['nested'] as Record<string, unknown>)['leaseToken']).toBe('[REDACTED]');
    expect((cleanMeta['nested'] as Record<string, unknown>)['safeCode']).toBe('STRIPE_TIMEOUT');

    const lines: string[] = [];
    const logger = createStructuredLogger('quickcart-test', {
      writeLine: (_lvl, serialized) => lines.push(serialized),
      nowFn: () => new Date('2026-12-13T12:00:00.000Z'),
    });
    logger.error(
      'worker_failed',
      { phone: '+919999999999', reason: 'Contact admin@quickcart.local' },
      'corr-stage16-log',
    );
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed['correlationId']).toBe('corr-stage16-log');
    expect(parsed['phone']).toBe('[REDACTED]');
    expect(parsed['reason']).toBe('Contact [REDACTED_EMAIL]');
  });

  it('enforces Stage 00 D-04 retention gates safely across all collections', () => {
    expect(evaluateRetentionCollectionEligibility('usersessions')).toEqual({ allowed: true });
    expect(evaluateRetentionCollectionEligibility('accounttokens')).toEqual({ allowed: true });

    for (const protectedCollection of [
      'auditlogs',
      'inventoryreservations',
      'orders',
      'orderstatushistories',
      'paymentattempts',
      'refunds',
      'inventorymovements',
      'deliveryassignments',
      'chatmessages',
    ] as const) {
      const check = evaluateRetentionCollectionEligibility(protectedCollection);
      expect(check.allowed).toBe(false);
    }
  });

  it('detects inventory counter bounds and reservation sum mismatches read-only', () => {
    const findings = detectInventoryInvariantAnomalies({
      items: [
        { id: oid(1), name: 'Organic Apples', onHand: 10, reserved: 2 },
        { id: oid(2), name: 'Almond Milk', onHand: 5, reserved: 4 },
        { id: oid(3), name: 'Sourdough Loaf', onHand: 2, reserved: 5 },
      ],
      activeReservedByProduct: new Map([
        [oid(1), 2],
        [oid(2), 1],
      ]),
      detectedAtIso: '2026-12-13T12:00:00.000Z',
    });

    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatchObject({
      kind: 'inventory_counter_mismatch',
      severity: 'warning',
      entityId: oid(2),
    });
    expect(findings[1]).toMatchObject({
      kind: 'inventory_counter_mismatch',
      severity: 'critical',
      entityId: oid(3),
    });
  });

  it('renews long-running worker leases periodically and stops cleanly when work settles or lock is lost', async () => {
    let renewCount = 0;
    const result = await withPeriodicLeaseRenewal(
      {
        renewLease: () => {
          renewCount += 1;
          return Promise.resolve(true);
        },
      },
      100,
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 260));
        return 'ok';
      },
    );
    expect(result).toBe('ok');
    expect(renewCount).toBeGreaterThanOrEqual(2);

    // Stops further renewal ticks after renewLease returns false
    let failedOnceCalls = 0;
    await withPeriodicLeaseRenewal(
      {
        renewLease: () => {
          failedOnceCalls += 1;
          return Promise.resolve(false);
        },
      },
      100,
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 260));
      },
    );
    expect(failedOnceCalls).toBe(1);
  });

  it('evaluates DVG §14 operational alert conditions from live metrics and queue counts', () => {
    const metrics = new InMemoryOperationalMetrics();
    for (let i = 0; i < 19; i++) {
      metrics.recordHttpRequest(200);
    }
    metrics.recordHttpRequest(500); // 1/20 = 5%
    metrics.recordReadinessFailure();
    metrics.recordWorkerOutcome('webhook', 'DeadLetter');

    const alerts = evaluateOperationalAlerts({
      metrics: metrics.snapshot(),
      stuckProcessingCount: 2,
      unmatchedPaymentCount: 1,
      failedRefundCount: 1,
      unresolvedCustodyCount: 3,
      readinessHealthy: false,
    });

    const codes = new Set(alerts.map((a) => a.code));
    expect(codes.has('READINESS_DEGRADED')).toBe(true);
    expect(codes.has('HIGH_5XX_RATE')).toBe(true);
    expect(codes.has('DEAD_LETTER_BACKLOG')).toBe(true);
    expect(codes.has('STUCK_PROCESSING_LEASE')).toBe(true);
    expect(codes.has('UNMATCHED_PAYMENT_DETECTED')).toBe(true);
    expect(codes.has('FAILED_REFUND_DETECTED')).toBe(true);
    expect(codes.has('FAILED_DELIVERY_CUSTODY_UNRESOLVED')).toBe(true);
  });
});
