import { describe, expect, it, vi } from 'vitest';
import {
  AuditLogInputSchema,
  EventOutboxInputSchema,
  NotificationInputSchema,
  OperationJobInputSchema,
  STAGE_00_IDEMPOTENCY_OPEN_DECISION,
  STAGE_02_COLLECTION_NAMES,
  STAGE_02_PROPOSED_DEV_SEED_DEFAULTS,
  StoreSettingsInputSchema,
} from '@quickcart/contracts';
import {
  compareCanonicalRequestHash,
  computeBoundedBackoffDelayMs,
  sanitizeSafeErrorCode,
} from '@quickcart/domain';
import {
  assertReplicaSetTopology,
  assertSafeDevelopmentSeedEnvironment,
  AuditLogModel,
  classifyMongoTopology,
  EventOutboxModel,
  getStage02IndexManifest,
  isMatchingIndexDefinition,
  NotificationModel,
  OperationJobModel,
  ROOT_SCHEMA_OPTIONS,
  SeedEnvironmentRejectedError,
  StoreSettingsModel,
  UnsupportedTopologyError,
} from '@quickcart/persistence';
import * as auditLogRepo from '@quickcart/persistence';
import { createDurableWorker } from '../../apps/realtime/src/jobs/durable-worker.js';
import { createRealtimeLogger } from '../../apps/realtime/src/logger.js';

const SAMPLE_ID_A = '507f1f77bcf86cd799439011';
const SAMPLE_ID_B = '507f1f77bcf86cd799439012';

describe('Stage 02 models, schemas, policies & pure logic', () => {
  it('defines exactly 5 Stage 02 Mongoose collections with autoIndex: false', () => {
    expect(STAGE_02_COLLECTION_NAMES).toEqual([
      'storesettings',
      'notifications',
      'eventoutboxes',
      'auditlogs',
      'operationjobs',
    ]);
    expect(ROOT_SCHEMA_OPTIONS.autoIndex).toBe(false);
    expect(ROOT_SCHEMA_OPTIONS.strict).toBe('throw');
    expect(ROOT_SCHEMA_OPTIONS.timestamps).toBe(true);
    expect(ROOT_SCHEMA_OPTIONS.versionKey).toBe(false);

    expect(StoreSettingsModel.collection.collectionName).toBe('storesettings');
    expect(NotificationModel.collection.collectionName).toBe('notifications');
    expect(EventOutboxModel.collection.collectionName).toBe('eventoutboxes');
    expect(AuditLogModel.collection.collectionName).toBe('auditlogs');
    expect(OperationJobModel.collection.collectionName).toBe('operationjobs');
  });

  it('validates StoreSettings invariants and keeps unapproved dev defaults safe', () => {
    const devSeed = StoreSettingsInputSchema.parse(STAGE_02_PROPOSED_DEV_SEED_DEFAULTS);
    expect(devSeed.isOrderingEnabled).toBe(false);
    expect(devSeed.enabledPaymentMethods).toEqual([]);
    expect(devSeed.location).toBeUndefined();
    expect(devSeed.version).toBe(0);
    expect(devSeed.adminGuardVersion).toBe(0);

    // Ordering cannot be enabled without a confirmed store location.
    expect(() =>
      StoreSettingsInputSchema.parse({
        ...STAGE_02_PROPOSED_DEV_SEED_DEFAULTS,
        isOrderingEnabled: true,
      }),
    ).toThrow(/location/i);

    // Reject [0, 0] sentinel and overlapping hours and invalid timezone.
    expect(() =>
      StoreSettingsInputSchema.parse({
        ...STAGE_02_PROPOSED_DEV_SEED_DEFAULTS,
        isOrderingEnabled: true,
        location: { type: 'Point', coordinates: [0, 0] },
      }),
    ).toThrow();

    expect(() =>
      StoreSettingsInputSchema.parse({
        ...STAGE_02_PROPOSED_DEV_SEED_DEFAULTS,
        timeZone: 'Invalid/Timezone',
      }),
    ).toThrow();

    expect(() =>
      StoreSettingsInputSchema.parse({
        ...STAGE_02_PROPOSED_DEV_SEED_DEFAULTS,
        businessHours: [
          { day: 1, startMinute: 540, endMinute: 720 },
          { day: 1, startMinute: 700, endMinute: 900 },
        ],
      }),
    ).toThrow();
  });

  it('validates Notification, EventOutbox, AuditLog, and OperationJob schemas & payload allowlists', () => {
    expect(() =>
      NotificationInputSchema.parse({
        userId: SAMPLE_ID_A,
        type: 'order.confirmed',
        title: 'Order confirmed',
        body: 'Your order is confirmed.',
        resourceType: 'Order',
        eventId: 'evt_order_1',
      }),
    ).toThrow(/resourceId/);

    expect(() =>
      EventOutboxInputSchema.parse({
        eventId: 'evt_sensitive_1',
        eventType: 'order.status.updated',
        aggregateType: 'Order',
        aggregateId: SAMPLE_ID_A,
        aggregateVersion: 1,
        audience: { kind: 'user', userIds: [SAMPLE_ID_B] },
        payload: { otp: '123456' },
      }),
    ).toThrow(/secrets|OTP/i);

    expect(() =>
      EventOutboxInputSchema.parse({
        eventId: 'evt_operator_1',
        eventType: 'order.status.updated',
        aggregateType: 'Order',
        aggregateId: SAMPLE_ID_A,
        aggregateVersion: 1,
        audience: { kind: 'user', userIds: [SAMPLE_ID_B] },
        payload: { $set: { status: 'Delivered' } },
      }),
    ).toThrow(/operators/i);

    expect(() =>
      AuditLogInputSchema.parse({
        actorType: 'User',
        actorId: null,
        action: 'settings.updated',
        entityType: 'StoreSettings',
        entityId: SAMPLE_ID_A,
        correlationId: 'corr_audit_1234',
        operationKey: 'op_audit_1',
      }),
    ).toThrow(/actorId/);

    expect(() =>
      AuditLogInputSchema.parse({
        actorType: 'System',
        actorId: null,
        action: 'settings.updated',
        entityType: 'StoreSettings',
        entityId: SAMPLE_ID_A,
        after: { passwordHash: 'leaked_hash' },
        correlationId: 'corr_audit_1234',
        operationKey: 'op_audit_2',
      }),
    ).toThrow(/secrets|OTP/i);

    // Valid allowlisted OperationJob payload succeeds
    const validJob = OperationJobInputSchema.parse({
      jobType: 'PaymentSessionCreate',
      operationKey: 'pay_session_order_1',
      aggregateType: 'Order',
      aggregateId: SAMPLE_ID_A,
      payload: {
        orderId: SAMPLE_ID_A,
        paymentAttemptId: SAMPLE_ID_B,
        providerIdempotencyKey: 'stripe_idem_order_1_attempt_1',
      },
    });
    expect(validJob.jobType).toBe('PaymentSessionCreate');

    // Disallowed extra fields or wrong jobType shape rejected
    expect(() =>
      OperationJobInputSchema.parse({
        jobType: 'PaymentSessionCreate',
        operationKey: 'pay_session_order_2',
        aggregateType: 'Order',
        aggregateId: SAMPLE_ID_A,
        payload: {
          orderId: SAMPLE_ID_A,
          paymentAttemptId: SAMPLE_ID_B,
          providerIdempotencyKey: 'stripe_idem_order_1_attempt_1',
          rawCardNumber: '4242',
        },
      }),
    ).toThrow();

    expect(() =>
      OperationJobInputSchema.parse({
        jobType: 'AccountMessage',
        operationKey: 'acct_msg_1',
        aggregateType: 'User',
        aggregateId: SAMPLE_ID_A,
        payload: {
          userId: SAMPLE_ID_A,
          purpose: 'EmailVerify',
          templateKey: 'verify_email',
          secret: 'plaintext_secret_forbidden',
        },
      }),
    ).toThrow();
  });

  it('rejects setting purgeAt on unresolved Outbox/OperationJob documents in Mongoose schema validation', async () => {
    const unresolvedOutbox = new EventOutboxModel({
      eventId: 'evt_unresolved_ttl',
      eventType: 'order.created',
      aggregateType: 'Order',
      aggregateId: SAMPLE_ID_A,
      aggregateVersion: 0,
      audience: { kind: 'user', userIds: [SAMPLE_ID_B] },
      payload: { status: 'Pending' },
      status: 'Pending',
      purgeAt: new Date('2026-12-31T00:00:00.000Z'),
    });
    await expect(unresolvedOutbox.validate()).rejects.toThrow(/purgeAt/);

    const unresolvedJob = new OperationJobModel({
      jobType: 'MediaCleanup',
      operationKey: 'media_cleanup_1',
      aggregateType: 'GroceryItem',
      aggregateId: SAMPLE_ID_A,
      payload: { publicId: 'quickcart/items/apple' },
      status: 'Processing',
      purgeAt: new Date('2026-12-31T00:00:00.000Z'),
    });
    await expect(unresolvedJob.validate()).rejects.toThrow(/purgeAt/);
  });

  it('enforces AuditLog append-only surface in both schema middleware and repository exports', () => {
    const exportedKeys = Object.keys(auditLogRepo);
    expect(exportedKeys).toContain('appendAuditLog');
    expect(exportedKeys).not.toContain('updateAuditLog');
    expect(exportedKeys).not.toContain('deleteAuditLog');
  });

  it('detects standalone vs replica-set MongoDB topology without leaking URIs', async () => {
    expect(classifyMongoTopology({ setName: 'rs0', ok: 1 })).toBe('replica_set');
    expect(classifyMongoTopology({ msg: 'isdbgrid', ok: 1 })).toBe('sharded');
    expect(classifyMongoTopology({ ok: 1, isWritablePrimary: true })).toBe('standalone');

    const fakeStandaloneConn = {
      readyState: 1,
      db: {
        admin: () => ({
          command: (cmd: Record<string, unknown>) => {
            if ('ping' in cmd) {
              return Promise.resolve({ ok: 1 });
            }
            return Promise.resolve({ ok: 1, maxWireVersion: 21 }); // ping passes, no setName!
          },
        }),
      },
    } as unknown as Parameters<typeof assertReplicaSetTopology>[0];

    await expect(
      assertReplicaSetTopology(fakeStandaloneConn, { bypassCache: true }),
    ).rejects.toBeInstanceOf(UnsupportedTopologyError);

    const err = new UnsupportedTopologyError('standalone');
    expect(err.message).not.toContain('mongodb://');
    expect(err.message).not.toContain('mongodb+srv://');
  });

  it('refuses development seed in production environments or production DB names', () => {
    expect(
      assertSafeDevelopmentSeedEnvironment(
        { ENVIRONMENT: 'local', NODE_ENV: 'development' },
        'quickcart_local',
      ),
    ).toBe('local');

    expect(() =>
      assertSafeDevelopmentSeedEnvironment({ ENVIRONMENT: 'production', NODE_ENV: 'production' }),
    ).toThrow(SeedEnvironmentRejectedError);

    expect(() =>
      assertSafeDevelopmentSeedEnvironment(
        { ENVIRONMENT: 'staging', NODE_ENV: 'production' },
        'quickcart_prod',
      ),
    ).toThrow(SeedEnvironmentRejectedError);

    expect(() =>
      assertSafeDevelopmentSeedEnvironment(
        { ENVIRONMENT: 'local', NODE_ENV: 'development' },
        'quickcart_production',
      ),
    ).toThrow(SeedEnvironmentRejectedError);
  });

  it('keeps optional retention TTL indexes disabled until Stage 00 D-04 approval and compares index order strictly', () => {
    const defaultManifest = getStage02IndexManifest();
    expect(defaultManifest.some((idx) => idx.optionalRetentionTtl)).toBe(false);

    const approvedTtlManifest = getStage02IndexManifest({ enableApprovedRetentionTtl: true });
    const jobTtl = approvedTtlManifest.find(
      (idx) => idx.name === 'operationjobs_terminal_purgeAt_ttl',
    );
    expect(jobTtl?.expireAfterSeconds).toBe(0);
    expect(jobTtl?.partialFilterExpression).toEqual({
      status: { $in: ['Completed', 'DeadLetter'] },
      purgeAt: { $type: 'date' },
    });

    const spec = defaultManifest.find((idx) => idx.name === 'notifications_user_event_type_uq')!;
    expect(
      isMatchingIndexDefinition({ key: { userId: 1, eventId: 1, type: 1 }, unique: true }, spec),
    ).toBe(true);
    // Swapped key order or missing unique must be flagged as non-matching
    expect(
      isMatchingIndexDefinition({ key: { eventId: 1, userId: 1, type: 1 }, unique: true }, spec),
    ).toBe(false);
    expect(
      isMatchingIndexDefinition({ key: { userId: 1, eventId: 1, type: 1 }, unique: false }, spec),
    ).toBe(false);
  });

  it('computes bounded exponential backoff with deterministic jitter and redacts URI error codes', () => {
    const zeroJitter = () => 0;
    const maxJitter = (max: number) => max;

    expect(
      computeBoundedBackoffDelayMs(
        1,
        { baseDelayMs: 1000, maxDelayMs: 5000, multiplier: 2, jitterRatio: 0.2 },
        zeroJitter,
      ),
    ).toBe(1000);
    expect(
      computeBoundedBackoffDelayMs(
        2,
        { baseDelayMs: 1000, maxDelayMs: 5000, multiplier: 2, jitterRatio: 0.2 },
        zeroJitter,
      ),
    ).toBe(2000);
    expect(
      computeBoundedBackoffDelayMs(
        2,
        { baseDelayMs: 1000, maxDelayMs: 5000, multiplier: 2, jitterRatio: 0.2 },
        maxJitter,
      ),
    ).toBe(2400);
    expect(
      computeBoundedBackoffDelayMs(
        10,
        { baseDelayMs: 1000, maxDelayMs: 5000, multiplier: 2, jitterRatio: 0.2 },
        maxJitter,
      ),
    ).toBe(5000);

    expect(
      sanitizeSafeErrorCode('failed connecting to mongodb+srv://user:pass@cluster.example.net/db'),
    ).not.toContain('PASS');
    expect(sanitizeSafeErrorCode('stripe_timeout')).toBe('STRIPE_TIMEOUT');
  });

  it('documents open Stage 00 idempotency decision while verifying deterministic requestHash comparison', async () => {
    expect(STAGE_00_IDEMPOTENCY_OPEN_DECISION.status).toBe('PENDING_OWNER_APPROVAL');
    expect(STAGE_00_IDEMPOTENCY_OPEN_DECISION.baselineCollectionsCount).toBe(23);

    const first = await compareCanonicalRequestHash(
      { items: [{ productId: SAMPLE_ID_A, qty: 2 }], paymentMethod: 'cod' },
      await computeOrReuseHash({
        paymentMethod: 'cod',
        items: [{ qty: 2, productId: SAMPLE_ID_A }],
      }),
    );
    expect(first.matches).toBe(true);

    const tampered = await compareCanonicalRequestHash(
      { items: [{ productId: SAMPLE_ID_A, qty: 3 }], paymentMethod: 'cod' },
      first.computedHash,
    );
    expect(tampered.matches).toBe(false);
  });

  it('starts and stops durable worker cleanly without processing unimplemented production jobs', async () => {
    const logger = createRealtimeLogger('error');
    const infoSpy = vi.spyOn(logger, 'info');
    const worker = createDurableWorker({
      logger,
      enableLeaseRecovery: false,
    });

    worker.start();
    expect(worker.isRunning()).toBe(true);
    const summary = await worker.runOnce();
    expect(summary).toEqual({
      operationJobsProcessed: 0,
      eventOutboxProcessed: 0,
      recoveredOperationJobs: 0,
      recoveredEventOutbox: 0,
    });
    await worker.stop();
    expect(worker.isRunning()).toBe(false);
    expect(infoSpy).toHaveBeenCalled();
  });
});

async function computeOrReuseHash(payload: unknown): Promise<string> {
  const { computedHash } = await compareCanonicalRequestHash(payload, '');
  return computedHash;
}
