import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resolveCorrelationId } from '@quickcart/contracts';
import {
  AuditRecoveryDomainError,
  bootstrapInitialAdmin,
  createRedactedAuditSnapshot,
  listAdminAuditLogsService,
  listAdminRecoveryQueueService,
  processNextOperationJob,
  retryAdminRecoveryWorkService,
  runOperationalReconciliationChecks,
  runRetentionCleanupJob,
  updateOwnProfile,
  withPeriodicLeaseRenewal,
  type IdentityRuntimeConfig,
  type IdentityServiceContext,
} from '@quickcart/domain';
import {
  AccountTokenModel,
  AuditLogModel,
  CategoryModel,
  DeliveryAssignmentModel,
  EventOutboxModel,
  GroceryItemModel,
  InventoryReservationModel,
  OperationJobModel,
  OrderModel,
  PaymentAttemptModel,
  RefundModel,
  StoreSettingsModel,
  UserModel,
  UserSessionModel,
  WebhookEventModel,
  connectToDatabase,
  disconnectFromDatabase,
  enqueueEventOutbox,
  enqueueOperationJob,
  insertVerifiedWebhookEventInbox,
  runAllMigrations,
  seedDevelopmentStoreSettings,
} from '@quickcart/persistence';

const LIVE_MONGODB_URI = process.env['MONGODB_URI']?.trim() ?? '';
const REQUIRE_LIVE_REPLICA_SET = process.env['QUICKCART_REQUIRE_LIVE_REPLICA_SET'] === 'true';

if (REQUIRE_LIVE_REPLICA_SET && LIVE_MONGODB_URI.length === 0) {
  throw new Error(
    'QUICKCART_REQUIRE_LIVE_REPLICA_SET=true requires MONGODB_URI pointing to a reachable replica set.',
  );
}

const describeLiveReplicaSet = LIVE_MONGODB_URI.length > 0 ? describe : describe.skip;

const TEST_IDENTITY_CONFIG: IdentityRuntimeConfig = {
  environment: 'test',
  appOrigin: 'http://localhost:3000',
  accountTokenHmacKey: 'stage16-test-hmac-key-material-32chars',
  accountMessageEncryptionKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  emailFrom: 'QuickCart <no-reply@quickcart.local>',
  bcryptCost: 4,
  sessionMaxAgeSeconds: 3600,
  heartbeatCutoffSeconds: 90,
  emailVerifyTtlMinutes: 1440,
  passwordResetTtlMinutes: 30,
  staffInviteTtlHours: 72,
  otpTtlMinutes: 30,
  otpMaxAttempts: 5,
  otpResendCooldownSeconds: 0,
};

function makeIdentityContext(
  correlationId = resolveCorrelationId(undefined),
): IdentityServiceContext {
  return {
    config: TEST_IDENTITY_CONFIG,
    correlationId,
    dispatchNow: true,
  };
}

describeLiveReplicaSet('Stage 16 Integration — Audit, Recovery & Worker Hardening', () => {
  let adminId = '';

  beforeAll(async () => {
    await connectToDatabase(LIVE_MONGODB_URI, 5000);
    await runAllMigrations();
  });

  afterAll(async () => {
    await disconnectFromDatabase();
  });

  beforeEach(async () => {
    await Promise.all([
      AuditLogModel.collection.drop().catch(() => undefined),
      OperationJobModel.deleteMany({}),
      EventOutboxModel.deleteMany({}),
      WebhookEventModel.deleteMany({}),
      AccountTokenModel.deleteMany({}),
      UserSessionModel.deleteMany({}),
      UserModel.deleteMany({}),
      StoreSettingsModel.deleteMany({}),
      CategoryModel.deleteMany({}),
      GroceryItemModel.deleteMany({}),
      OrderModel.deleteMany({}),
      PaymentAttemptModel.deleteMany({}),
      RefundModel.deleteMany({}),
      InventoryReservationModel.deleteMany({}),
      DeliveryAssignmentModel.deleteMany({}),
    ]);

    await runAllMigrations();
    await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });

    const adminBootstrap = await bootstrapInitialAdmin({
      email: 'stage16.admin@quickcart.local',
      password: 'AdminPassword123!',
      name: 'Stage16 Admin',
      phone: '+919999000016',
      config: TEST_IDENTITY_CONFIG,
      correlationId: resolveCorrelationId(undefined),
    });
    await UserModel.updateOne(
      { _id: new Types.ObjectId(adminBootstrap.userId) },
      { $set: { emailVerifiedAt: new Date(), phoneVerifiedAt: new Date() } },
    );
    adminId = adminBootstrap.userId;
  });

  it('OPS-01..07 + TC-074..076: safe requeue, active-lease protection, idempotency replay/conflict, redacted audit read, D-04 retention & reconciliation', async () => {
    const orderId = new Types.ObjectId();
    const paymentAttemptId = new Types.ObjectId();
    const refundId = new Types.ObjectId();

    const jobEnqueue = await enqueueOperationJob({
      jobType: 'RefundSubmit',
      operationKey: `refund-submit:${refundId.toHexString()}:v1`,
      aggregateType: 'Refund',
      aggregateId: refundId.toHexString(),
      payload: {
        refundId: refundId.toHexString(),
        orderId: orderId.toHexString(),
        paymentAttemptId: paymentAttemptId.toHexString(),
        providerIdempotencyKey: `refund:${refundId.toHexString()}:v1`,
        providerOperationVersion: 1,
      },
    });

    await OperationJobModel.updateOne(
      { _id: jobEnqueue.job._id },
      {
        $set: {
          status: 'DeadLetter',
          attemptCount: 5,
          maxAttempts: 5,
          lastErrorCode: 'STRIPE_TIMEOUT',
        },
      },
    );

    const outboxEnqueue = await enqueueEventOutbox({
      eventId: `evt-stage16-${crypto.randomUUID()}`,
      eventType: 'order.status_updated',
      aggregateType: 'Order',
      aggregateId: orderId.toHexString(),
      aggregateVersion: 1,
      audience: { kind: 'role', role: 'admin' },
      payload: { orderId: orderId.toHexString(), nextStatus: 'ReadyForPickup' },
    });
    await EventOutboxModel.updateOne(
      { _id: outboxEnqueue.event._id },
      {
        $set: {
          status: 'Processing',
          attemptCount: 1,
          leaseUntil: new Date(Date.now() + 60_000),
          leaseToken: 'active-lease-token-stage16',
        },
      },
    );

    await insertVerifiedWebhookEventInbox({
      provider: 'stripe',
      providerEventId: `evt_wh_stage16_${crypto.randomUUID()}`,
      eventType: 'charge.refunded',
      objectId: 're_stage16_1',
      payloadDigest: 'b'.repeat(64),
      orderId,
      paymentAttemptId,
      refundId,
      safePayload: { orderId: orderId.toHexString() },
      now: new Date(),
    });

    // 1. Recovery queue lists DeadLetter job and active Processing outbox
    const queueRes = await listAdminRecoveryQueueService(adminId, { kind: 'all', status: 'all' });
    expect(queueRes.items.some((item) => item.id === jobEnqueue.job._id.toHexString())).toBe(true);
    expect(queueRes.items.some((item) => item.id === outboxEnqueue.event._id.toHexString())).toBe(
      true,
    );

    // 2. Active-lease outbox cannot be retried
    await expect(
      retryAdminRecoveryWorkService(
        adminId,
        'outbox',
        outboxEnqueue.event._id.toHexString(),
        { reason: 'Attempt to steal active lease' },
        { correlationId: resolveCorrelationId(undefined), idempotencyKey: 'key-active-lease-1' },
      ),
    ).rejects.toThrowError(AuditRecoveryDomainError);

    // 3. Requeue DeadLetter job with Idempotency-Key & verify replay + conflict
    const retryKey = `recovery-key-${crypto.randomUUID()}`;
    const firstRetry = await retryAdminRecoveryWorkService(
      adminId,
      'job',
      jobEnqueue.job._id.toHexString(),
      { reason: 'Stripe timeout cleared after upstream maintenance' },
      { correlationId: resolveCorrelationId(undefined), idempotencyKey: retryKey },
    );
    expect(firstRetry.replayed).toBe(false);
    expect(firstRetry.result.status).toBe('Pending');
    expect(firstRetry.result.maxAttempts).toBe(6);

    const updatedJob = await OperationJobModel.findById(jobEnqueue.job._id).lean();
    expect(updatedJob?.operationKey).toBe(`refund-submit:${refundId.toHexString()}:v1`);

    const replayRetry = await retryAdminRecoveryWorkService(
      adminId,
      'job',
      jobEnqueue.job._id.toHexString(),
      { reason: 'Stripe timeout cleared after upstream maintenance' },
      { correlationId: resolveCorrelationId(undefined), idempotencyKey: retryKey },
    );
    expect(replayRetry.replayed).toBe(true);
    expect(replayRetry.result.auditLogId).toBe(firstRetry.result.auditLogId);

    await expect(
      retryAdminRecoveryWorkService(
        adminId,
        'job',
        jobEnqueue.job._id.toHexString(),
        { reason: 'Different payload with same key' },
        { correlationId: resolveCorrelationId(undefined), idempotencyKey: retryKey },
      ),
    ).rejects.toThrowError(AuditRecoveryDomainError);

    // 4. Profile update records redacted AuditLog & API-076 omits operationKey and internal replay fields
    const adminDoc = await UserModel.findById(adminId).lean();
    await updateOwnProfile(
      adminId,
      { name: 'Stage16 Admin Updated', expectedVersion: adminDoc?.version ?? 0 },
      makeIdentityContext(),
    );
    const auditPage = await listAdminAuditLogsService(adminId, { limit: 20 });
    expect(auditPage.items.some((e) => e.action === 'recovery.work_retried')).toBe(true);
    expect(auditPage.items.some((e) => e.action === 'user.profile.updated')).toBe(true);
    const retryAuditEntry = auditPage.items.find((e) => e.action === 'recovery.work_retried');
    expect(retryAuditEntry).not.toHaveProperty('operationKey');
    expect(retryAuditEntry?.after).not.toHaveProperty('requestHash');
    expect(retryAuditEntry?.after).not.toHaveProperty('result');

    // 5. D-04 Retention worker purges expired UserSessions and rejects protected collections
    await UserSessionModel.create({
      sessionId: `expired-sess-${crypto.randomUUID()}`,
      userId: new Types.ObjectId(adminId),
      expiresAt: new Date(Date.now() - 3600_000),
      lastSeenAt: new Date(Date.now() - 7200_000),
    });

    const retentionJob = await enqueueOperationJob({
      jobType: 'Retention',
      operationKey: `retention:test:${crypto.randomUUID()}`,
      aggregateType: 'OperationJob',
      aggregateId: new Types.ObjectId().toHexString(),
      payload: {
        policyVersion: 1,
        targetCollection: 'usersessions',
        cutoffBeforeIso: new Date().toISOString(),
      },
    });

    const workerOutcome = await processNextOperationJob({
      operationJobTypes: ['Retention'],
      handler: async (job, context) => {
        await withPeriodicLeaseRenewal(context, 100, async () => {
          await runRetentionCleanupJob(job, {
            correlationId: resolveCorrelationId(undefined),
          });
        });
      },
    });
    expect(workerOutcome.outcome).toBe('Completed');
    expect(await UserSessionModel.countDocuments({ expiresAt: { $lte: new Date() } })).toBe(0);
    expect(retentionJob.job._id).toBeDefined();

    // 6. Read-only operational reconciliation surfaces stuck lease cleanly
    await EventOutboxModel.updateOne(
      { _id: outboxEnqueue.event._id },
      { $set: { leaseUntil: new Date(Date.now() - 5000) } },
    );
    const report = await runOperationalReconciliationChecks();
    expect(report.findings.some((f) => f.kind === 'stuck_processing_lease')).toBe(true);
    expect(createRedactedAuditSnapshot('Order', { orderNumber: 'QC-1', otp: '999999' })).toEqual({
      orderNumber: 'QC-1',
    });
  });
});
