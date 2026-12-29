import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  AuditEntryDtoSchema,
  RecoveryItemDtoSchema,
  RecoveryRetryResultDtoSchema,
  type RecoveryItemDto,
} from '@quickcart/contracts';
import {
  AuditRecoveryDomainError,
  buildRecoveryItemsFromSnapshot,
  computeAuditFilterDigest,
  computeRecoveryFilterDigest,
  createRedactedAuditSnapshot,
  decodeAuditCursor,
  decodeRecoveryCursor,
  encodeAuditCursor,
  encodeRecoveryCursor,
  evaluateRecoveryWorkRetryEligibility,
  redactAuditSnapshot,
  resolveUtcBoundsForCalendarRange,
  sortAndPaginateRecoveryItems,
} from '@quickcart/domain';
import type { RecoveryRawCollectionsSnapshot } from '@quickcart/persistence';

function oid(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

describe('Stage 16 Audit Redaction, Filter-Bound Cursors & Recovery Queue Projections', () => {
  it('enforces allowlist-first redaction and strips secrets, PII, coordinates, and internal replay state', () => {
    const rawSnapshot: Record<string, unknown> = {
      orderId: oid(1).toHexString(),
      orderNumber: 'QC-2026-1001',
      status: 'Assigned',
      previousStatus: 'ReadyForPickup',
      nextStatus: 'Assigned',
      totalMinor: 2599,
      // Forbidden fields that MUST be stripped:
      otp: '123456',
      otpCode: '654321',
      passwordHash: '$2b$10$secret',
      rawToken: 'tok_raw_secret',
      tokenDigest: 'digest123',
      leaseToken: 'lease_secret_abc',
      rawPayload: { stripeCard: '4242' },
      lat: 12.9716,
      lng: 77.5946,
      coordinates: [77.5946, 12.9716],
      deliveryAddress: { line1: '14 Church St', postalCode: '560001' },
      phone: '+919999999999',
      email: 'customer@example.com',
      messageText: 'Meet at rear gate',
      operationKey: 'op_key_secret_123',
      requestHash: 'hash_abc',
      result: { kind: 'job' },
      reason: 'Operator dispatched customer@example.com order',
    };

    const redacted = redactAuditSnapshot('Order', rawSnapshot, {
      stripInternalReplayFields: true,
    });

    expect(redacted).toBeDefined();
    expect(redacted?.['orderNumber']).toBe('QC-2026-1001');
    expect(redacted?.['totalMinor']).toBe(2599);
    expect(redacted?.['reason']).toBe('Operator dispatched [REDACTED_EMAIL] order');

    for (const forbiddenKey of [
      'otp',
      'otpCode',
      'passwordHash',
      'rawToken',
      'tokenDigest',
      'leaseToken',
      'rawPayload',
      'lat',
      'lng',
      'coordinates',
      'deliveryAddress',
      'phone',
      'email',
      'messageText',
      'operationKey',
      'requestHash',
      'result',
    ]) {
      expect(redacted).not.toHaveProperty(forbiddenKey);
    }

    const writeSnapshot = createRedactedAuditSnapshot('User', {
      role: 'customer',
      emailChanged: true,
      phone: '+919876543210',
      email: 'user@example.com',
    });
    expect(writeSnapshot).toEqual({
      role: 'customer',
      emailChanged: true,
    });
  });

  it('rejects malformed or filter-mismatched audit and recovery cursors with 400 CURSOR_INVALID', () => {
    const auditDigest = computeAuditFilterDigest({ action: 'recovery.work_retried', limit: 20 });
    const otherAuditDigest = computeAuditFilterDigest({ action: 'order.cancelled', limit: 20 });
    const cursor = encodeAuditCursor(
      { occurredAt: new Date('2026-12-13T10:00:00.000Z'), id: oid(12) },
      auditDigest,
    );

    const decoded = decodeAuditCursor(cursor, auditDigest);
    expect(decoded.id.toHexString()).toBe(oid(12).toHexString());
    expect(decoded.occurredAt.toISOString()).toBe('2026-12-13T10:00:00.000Z');

    expect(() => decodeAuditCursor(cursor, otherAuditDigest)).toThrowError(
      AuditRecoveryDomainError,
    );
    try {
      decodeAuditCursor(cursor, otherAuditDigest);
    } catch (err) {
      expect((err as AuditRecoveryDomainError).httpStatus).toBe(400);
      expect((err as AuditRecoveryDomainError).code).toBe('CURSOR_INVALID');
    }

    const recoveryDigest = computeRecoveryFilterDigest({ kind: 'all', status: 'all', limit: 20 });
    const recCursor = encodeRecoveryCursor(
      { ts: 1765620000000, kind: 'job', id: oid(4).toHexString() },
      recoveryDigest,
    );
    expect(decodeRecoveryCursor(recCursor, recoveryDigest)).toEqual({
      ts: 1765620000000,
      kind: 'job',
      id: oid(4).toHexString(),
    });
    expect(() => decodeRecoveryCursor('not-valid-base64', recoveryDigest)).toThrowError(
      AuditRecoveryDomainError,
    );
  });

  it('validates store calendar date range ordering with 400 DATE_RANGE_INVALID', () => {
    expect(() =>
      resolveUtcBoundsForCalendarRange('2026-12-14', '2026-12-12', 'Asia/Kolkata'),
    ).toThrowError(AuditRecoveryDomainError);

    const bounds = resolveUtcBoundsForCalendarRange('2026-12-13', '2026-12-13', 'Asia/Kolkata');
    expect(bounds.startUtc?.toISOString()).toBe('2026-12-12T18:30:00.000Z');
    expect(bounds.endUtc?.toISOString()).toBe('2026-12-13T18:30:00.000Z');
  });

  it('enforces retry eligibility rules across active leases, Completed, DeadLetter, and 50-attempt ceilings', () => {
    const now = new Date('2026-12-13T12:00:00.000Z');

    const activeLease = evaluateRecoveryWorkRetryEligibility({
      status: 'Processing',
      attemptCount: 2,
      maxAttempts: 5,
      leaseUntil: new Date('2026-12-13T12:05:00.000Z'),
      now,
    });
    expect(activeLease).toMatchObject({ retryable: false, reasonCode: 'LEASE_ACTIVE' });

    const expiredLease = evaluateRecoveryWorkRetryEligibility({
      status: 'Processing',
      attemptCount: 2,
      maxAttempts: 5,
      leaseUntil: new Date('2026-12-13T11:55:00.000Z'),
      now,
    });
    expect(expiredLease).toEqual({ retryable: true, nextMaxAttempts: 5 });

    const completed = evaluateRecoveryWorkRetryEligibility({
      status: 'Completed',
      attemptCount: 1,
      maxAttempts: 5,
      leaseUntil: null,
      now,
    });
    expect(completed).toMatchObject({ retryable: false, reasonCode: 'NOT_RETRYABLE' });

    const deadLetter = evaluateRecoveryWorkRetryEligibility({
      status: 'DeadLetter',
      attemptCount: 5,
      maxAttempts: 5,
      leaseUntil: null,
      now,
    });
    expect(deadLetter).toEqual({ retryable: true, nextMaxAttempts: 6 });

    const exhaustedCeiling = evaluateRecoveryWorkRetryEligibility({
      status: 'DeadLetter',
      attemptCount: 50,
      maxAttempts: 50,
      leaseUntil: null,
      now,
    });
    expect(exhaustedCeiling).toMatchObject({ retryable: false, reasonCode: 'NOT_RETRYABLE' });
  });

  it('projects all 9 recovery categories safely without raw secrets or leaseTokens and paginates deterministically', () => {
    const now = new Date('2026-12-13T12:00:00.000Z');
    const orderId = oid(100);
    const snapshot: RecoveryRawCollectionsSnapshot = {
      operationJobs: [
        {
          _id: oid(1),
          jobType: 'RefundSubmit',
          operationKey: 'secret-op-key',
          aggregateType: 'Refund',
          aggregateId: oid(201),
          payload: { orderId: orderId.toHexString() },
          status: 'DeadLetter',
          attemptCount: 5,
          maxAttempts: 5,
          nextAttemptAt: new Date('2026-12-13T11:00:00.000Z'),
          leaseUntil: null,
          leaseToken: 'secret-lease-token',
          processedAt: null,
          lastErrorCode: 'STRIPE_TIMEOUT',
          resolvedAt: null,
          resolvedBy: null,
          purgeAt: null,
          updatedAt: new Date('2026-12-13T11:50:00.000Z'),
        },
      ],
      eventOutboxes: [
        {
          _id: oid(2),
          eventId: 'evt-1',
          eventType: 'order.status_updated',
          aggregateType: 'Order',
          aggregateId: orderId,
          aggregateVersion: 3,
          audience: { kind: 'role', role: 'admin' },
          payload: { orderNumber: 'QC-100', privateToken: 'never-exposed' },
          status: 'Retry',
          attemptCount: 2,
          maxAttempts: 5,
          nextAttemptAt: new Date('2026-12-13T11:40:00.000Z'),
          leaseUntil: null,
          leaseToken: null,
          processedAt: null,
          lastErrorCode: 'SOCKET_PUBLISH_FAILED',
          purgeAt: null,
          updatedAt: new Date('2026-12-13T11:45:00.000Z'),
        },
      ],
      webhookEvents: [
        {
          _id: oid(3),
          provider: 'stripe',
          providerEventId: 'evt_stripe_1',
          eventType: 'payment_intent.succeeded',
          objectId: 'pi_1',
          payloadDigest: 'a'.repeat(64),
          orderId,
          paymentAttemptId: oid(301),
          refundId: null,
          safePayload: { internalNote: 'do-not-return' },
          status: 'DeadLetter',
          attemptCount: 5,
          maxAttempts: 5,
          nextAttemptAt: new Date('2026-12-13T11:30:00.000Z'),
          leaseUntil: null,
          leaseToken: null,
          processedAt: null,
          lastErrorCode: 'TX_CONFLICT',
          receivedAt: new Date('2026-12-13T11:35:00.000Z'),
          purgeAt: null,
          version: 2,
        },
      ],
      paymentAttempts: [
        {
          _id: oid(4),
          orderId,
          customerId: oid(801),
          attemptNumber: 1,
          provider: 'stripe',
          method: 'stripe',
          status: 'Failed',
          amountMinor: 1200,
          currency: 'INR',
          idempotencyKey: 'key-stage16-unit-attempt-1',
          isPrimary: false,
          checkoutUrl: null,
          expiresAt: null,
          settledAt: null,
          failureCode: 'CARD_DECLINED',
          failureReason: 'Card declined by issuer',
          version: 1,
          updatedAt: new Date('2026-12-13T11:25:00.000Z'),
        },
      ],
      refunds: [
        {
          _id: oid(5),
          orderId,
          paymentAttemptId: oid(301),
          customerId: oid(801),
          provider: 'stripe',
          amountMinor: 1200,
          currency: 'INR',
          reasonType: 'Cancellation',
          reason: 'Customer cancelled order',
          status: 'RefundFailed',
          stripeRefundId: null,
          providerOperationVersion: 1,
          providerIdempotencyKey: 'refund:1:v1',
          priorProviderOperations: [],
          failureCode: 'PROVIDER_ERROR',
          failureReason: 'Stripe API transient error',
          refundedAt: null,
          failedAt: new Date('2026-12-13T11:20:00.000Z'),
          initiatedBy: oid(999),
          version: 1,
          updatedAt: new Date('2026-12-13T11:20:00.000Z'),
        },
      ],
      overdueReservations: [
        {
          _id: oid(6),
          orderId,
          customerId: oid(801),
          items: [{ productId: oid(401), quantity: 2 }],
          status: 'Active',
          reservationMinutes: 15,
          expiresAt: new Date('2026-12-13T11:10:00.000Z'),
          committedAt: null,
          releasedAt: null,
          version: 0,
        },
      ],
      assignments: [
        {
          _id: oid(7),
          orderId,
          attemptNumber: 1,
          assignedTo: null,
          isActive: false,
          status: 'Expired',
          dispatchedBy: oid(999),
          broadcastedAt: new Date('2026-12-13T10:50:00.000Z'),
          expiresAt: new Date('2026-12-13T11:05:00.000Z'),
          acceptedAt: null,
          pickedUpAt: null,
          startedAt: null,
          completedAt: null,
          expiredAt: new Date('2026-12-13T11:05:00.000Z'),
          failedAt: null,
          cancelledAt: null,
          custodyStatus: 'None',
          payoutMinor: 3500,
          currency: 'INR',
          version: 1,
          updatedAt: new Date('2026-12-13T11:05:00.000Z'),
        },
        {
          _id: oid(8),
          orderId,
          attemptNumber: 2,
          assignedTo: oid(501),
          isActive: true,
          status: 'Failed',
          dispatchedBy: oid(999),
          broadcastedAt: new Date('2026-12-13T10:55:00.000Z'),
          expiresAt: new Date('2026-12-13T11:00:00.000Z'),
          acceptedAt: new Date('2026-12-13T10:56:00.000Z'),
          pickedUpAt: new Date('2026-12-13T10:58:00.000Z'),
          startedAt: new Date('2026-12-13T10:59:00.000Z'),
          completedAt: null,
          expiredAt: null,
          failedAt: new Date('2026-12-13T11:02:00.000Z'),
          cancelledAt: null,
          failureReasonType: 'CustomerUnavailable',
          failureReason: 'Customer did not respond',
          custodyStatus: 'Held',
          payoutMinor: 3500,
          currency: 'INR',
          version: 3,
          updatedAt: new Date('2026-12-13T11:02:00.000Z'),
        },
      ],
      deliveryFailedOrders: [],
      ordersById: new Map([
        [
          orderId.toHexString(),
          {
            _id: orderId,
            orderNumber: 'QC-2026-1001',
            orderStatus: 'DeliveryFailed',
            paymentStatus: 'Paid',
          },
        ],
      ]),
    };

    const items = buildRecoveryItemsFromSnapshot(snapshot, now);
    expect(items).toHaveLength(8);
    expect(items.every((item) => RecoveryItemDtoSchema.safeParse(item).success)).toBe(true);
    expect(JSON.stringify(items)).not.toContain('secret-lease-token');
    expect(JSON.stringify(items)).not.toContain('secret-op-key');
    expect(JSON.stringify(items)).not.toContain('never-exposed');

    const filterDigest = computeRecoveryFilterDigest({ kind: 'all', status: 'all', limit: 3 });
    const page1 = sortAndPaginateRecoveryItems(items, { limit: 3, filterDigest });
    expect(page1.items).toHaveLength(3);
    expect(page1.meta.nextCursor).not.toBeNull();

    const page2Cursor = decodeRecoveryCursor(page1.meta.nextCursor!, filterDigest);
    const page2 = sortAndPaginateRecoveryItems(items, {
      limit: 3,
      filterDigest,
      cursor: page2Cursor,
    });
    expect(page2.items).toHaveLength(3);

    const page1Ids = new Set(page1.items.map((x: RecoveryItemDto) => `${x.kind}:${x.id}`));
    for (const x of page2.items) {
      expect(page1Ids.has(`${x.kind}:${x.id}`)).toBe(false);
    }
  });

  it('validates strict AuditEntryDto and RecoveryRetryResultDto contracts', () => {
    const validAudit = AuditEntryDtoSchema.safeParse({
      id: oid(1).toHexString(),
      actorType: 'User',
      actorId: oid(2).toHexString(),
      actorName: 'Store Admin',
      action: 'recovery.work_retried',
      entityType: 'OperationJob',
      entityId: oid(3).toHexString(),
      after: { status: 'Pending' },
      correlationId: 'corr-stage16-1234',
      occurredAt: '2026-12-13T12:00:00.000Z',
    });
    expect(validAudit.success).toBe(true);

    // Extra operationKey must be rejected by strict schema
    const leakedOpKey = AuditEntryDtoSchema.safeParse({
      id: oid(1).toHexString(),
      actorType: 'System',
      actorId: null,
      action: 'retention.executed',
      entityType: 'OperationJob',
      entityId: oid(3).toHexString(),
      correlationId: 'corr-stage16-1234',
      occurredAt: '2026-12-13T12:00:00.000Z',
      operationKey: 'should_fail_strict',
    });
    expect(leakedOpKey.success).toBe(false);

    const validRetryResult = RecoveryRetryResultDtoSchema.safeParse({
      kind: 'job',
      id: oid(1).toHexString(),
      status: 'Pending',
      maxAttempts: 6,
      nextAttemptAt: '2026-12-13T12:00:00.000Z',
      resolvedAt: '2026-12-13T12:00:00.000Z',
      resolvedBy: oid(2).toHexString(),
      resolutionReason: 'Provider recovered after outage',
      auditLogId: oid(3).toHexString(),
    });
    expect(validRetryResult.success).toBe(true);
  });
});
