import mongoose, { Types } from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  STAGE_00_IDEMPOTENCY_OPEN_DECISION,
  STAGE_02_COLLECTION_NAMES,
} from '@quickcart/contracts';
import {
  compareCanonicalRequestHash,
  processNextEventOutbox,
  processNextOperationJob,
  recordAdminGuardMutationTransaction,
  runDurableLeaseRecoverySweep,
  WorkExecutionError,
} from '@quickcart/domain';
import {
  appendAuditLog,
  assertReplicaSetTopology,
  AuditLogModel,
  claimNextDueWork,
  completeLeasedWork,
  connectToDatabase,
  createNotificationIdempotent,
  disconnectFromDatabase,
  enqueueEventOutbox,
  enqueueOperationJob,
  EventOutboxModel,
  failLeasedWork,
  getStoreSettingsLean,
  MigrationConflictError,
  NotificationModel,
  OperationJobModel,
  recoverExpiredLeases,
  runStage02Migrations,
  seedDevelopmentStoreSettings,
  StoreSettingsModel,
  withTransaction,
} from '@quickcart/persistence';
import { createDurableWorker } from '../../apps/realtime/src/jobs/durable-worker.js';
import { createRealtimeLogger } from '../../apps/realtime/src/logger.js';

const LIVE_MONGODB_URI = process.env['MONGODB_URI']?.trim() ?? '';
const REQUIRE_LIVE_REPLICA_SET = process.env['QUICKCART_REQUIRE_LIVE_REPLICA_SET'] === 'true';

if (REQUIRE_LIVE_REPLICA_SET && LIVE_MONGODB_URI.length === 0) {
  throw new Error(
    'QUICKCART_REQUIRE_LIVE_REPLICA_SET=true requires MONGODB_URI pointing to a reachable replica set.',
  );
}

const describeLiveReplicaSet = LIVE_MONGODB_URI.length > 0 ? describe : describe.skip;

function createInjectedClock(initialIso = '2026-12-05T10:00:00.000Z') {
  let currentMs = new Date(initialIso).getTime();
  return {
    now: () => new Date(currentMs),
    advanceMs: (deltaMs: number) => {
      currentMs += deltaMs;
      return new Date(currentMs);
    },
  };
}

describeLiveReplicaSet(
  'Stage 02 MongoDB replica-set persistence & durable work integration',
  () => {
    beforeAll(async () => {
      await connectToDatabase(LIVE_MONGODB_URI, 5000);
      await assertReplicaSetTopology();
      await runStage02Migrations();
      await runStage02Migrations();
    });

    beforeEach(async () => {
      await Promise.all([
        StoreSettingsModel.deleteMany({}).exec(),
        NotificationModel.deleteMany({}).exec(),
        EventOutboxModel.deleteMany({}).exec(),
        AuditLogModel.deleteMany({}).exec(),
        OperationJobModel.deleteMany({}).exec(),
      ]);
    });

    afterAll(async () => {
      await disconnectFromDatabase().catch(() => undefined);
    });

    it('builds strictly the 5 Stage 02 collections with repeatable migrations and safe singleton seeding', async () => {
      const db = mongoose.connection.db!;
      const secondRun = await runStage02Migrations();
      expect(secondRun.createdCollections).toEqual([]);
      expect(secondRun.indexes.every((idx) => idx.action === 'already_applied')).toBe(true);

      const actualCollections = (await db.listCollections({}, { nameOnly: true }).toArray())
        .map((entry) => entry.name)
        .sort();
      expect(actualCollections).toEqual([...STAGE_02_COLLECTION_NAMES].sort());

      const seedEnv = { ENVIRONMENT: 'test', NODE_ENV: 'test' };
      const firstSeed = await seedDevelopmentStoreSettings(seedEnv);
      expect(firstSeed.inserted).toBe(true);
      expect(firstSeed.settings.isOrderingEnabled).toBe(false);
      expect(firstSeed.settings.enabledPaymentMethods).toEqual([]);
      expect(firstSeed.settings.location).toBeUndefined();
      expect(firstSeed.settings.version).toBe(0);
      expect(firstSeed.settings.adminGuardVersion).toBe(0);

      // Mutate singleton settings, then re-seed twice (including concurrent race) -> preserved!
      await StoreSettingsModel.updateOne(
        { storeKey: 'default' },
        {
          $set: {
            name: 'Modified Store Display Name',
            version: 7,
            adminGuardVersion: 3,
          },
        },
      ).exec();

      const [raceA, raceB] = await Promise.all([
        seedDevelopmentStoreSettings(seedEnv),
        seedDevelopmentStoreSettings(seedEnv),
      ]);
      expect(raceA.inserted).toBe(false);
      expect(raceB.inserted).toBe(false);
      expect(raceA.preservedExisting).toBe(true);
      expect(raceA.settings.name).toBe('Modified Store Display Name');
      expect(raceA.settings.version).toBe(7);
      expect(raceA.settings.adminGuardVersion).toBe(3);
    });

    it('aborts migration cleanly with diagnostics on conflicting indexes or pre-existing duplicates without altering data', async () => {
      const client = mongoose.connection.getClient();
      const diagDbName = `${mongoose.connection.db!.databaseName}_diag_${Date.now()}`;
      const diagConn = mongoose.connection.useDb(diagDbName, { useCache: false });

      try {
        const diagDb = client.db(diagDbName);
        await diagDb.createCollection('storesettings');
        await diagDb
          .collection('storesettings')
          .insertOne({ storeKey: 'default', name: 'Original' });
        // Create incompatible non-unique index with matching name
        await diagDb
          .collection('storesettings')
          .createIndex({ storeKey: 1 }, { name: 'storesettings_storeKey_uq', unique: false });

        await expect(runStage02Migrations({ connection: diagConn })).rejects.toThrow(
          MigrationConflictError,
        );
        const preservedDoc = await diagDb
          .collection('storesettings')
          .findOne({ storeKey: 'default' });
        expect(preservedDoc?.['name']).toBe('Original');

        // Now test pre-existing duplicate key data detection on auditlogs
        await diagDb.collection('storesettings').dropIndex('storesettings_storeKey_uq');
        await diagDb.createCollection('auditlogs');
        await diagDb.collection('auditlogs').insertMany([
          { operationKey: 'dup_op_key_1', action: 'a' },
          { operationKey: 'dup_op_key_1', action: 'b' },
        ]);

        await expect(runStage02Migrations({ connection: diagConn })).rejects.toMatchObject({
          code: 'DUPLICATE_KEY_DATA',
          collection: 'auditlogs',
        });
        expect(
          await diagDb.collection('auditlogs').countDocuments({ operationKey: 'dup_op_key_1' }),
        ).toBe(2);
      } finally {
        await client
          .db(diagDbName)
          .dropDatabase()
          .catch(() => undefined);
      }
    });

    it('rolls back StoreSettings, AuditLog, and EventOutbox atomically on transaction failure and commits all on success', async () => {
      await seedDevelopmentStoreSettings({ ENVIRONMENT: 'test', NODE_ENV: 'test' });
      const initialSettings = await getStoreSettingsLean();
      expect(initialSettings).not.toBeNull();

      const adminId = new Types.ObjectId().toHexString();
      const targetUserId = new Types.ObjectId().toHexString();

      await expect(
        recordAdminGuardMutationTransaction({
          actorType: 'User',
          actorId: adminId,
          action: 'user.role.updated',
          entityType: 'User',
          entityId: targetUserId,
          reason: 'Stage 02 rollback test',
          correlationId: 'corr_tx_rollback_1',
          operationKey: 'op_tx_rollback_1',
          before: { role: 'customer' },
          after: { role: 'delivery' },
          outboxEvent: {
            eventId: 'evt_tx_rollback_1',
            eventType: 'user.role.updated',
            audience: { kind: 'user', userIds: [targetUserId] },
            payload: { role: 'delivery' },
          },
          afterWritesHook: () => Promise.reject(new Error('FORCED_MID_TRANSACTION_FAILURE')),
        }),
      ).rejects.toThrow('FORCED_MID_TRANSACTION_FAILURE');

      // Zero partial writes verified
      const afterRollbackSettings = await getStoreSettingsLean();
      expect(afterRollbackSettings?.adminGuardVersion).toBe(0);
      expect(await AuditLogModel.countDocuments({ operationKey: 'op_tx_rollback_1' })).toBe(0);
      expect(await EventOutboxModel.countDocuments({ eventId: 'evt_tx_rollback_1' })).toBe(0);

      // Now verify clean commit + AuditLog append-only guard
      const committed = await recordAdminGuardMutationTransaction({
        actorType: 'User',
        actorId: adminId,
        action: 'user.role.updated',
        entityType: 'User',
        entityId: targetUserId,
        reason: 'Stage 02 commit test',
        correlationId: 'corr_tx_commit_1',
        operationKey: 'op_tx_commit_1',
        before: { role: 'customer' },
        after: { role: 'delivery' },
        outboxEvent: {
          eventId: 'evt_tx_commit_1',
          eventType: 'user.role.updated',
          audience: { kind: 'user', userIds: [targetUserId] },
          payload: { role: 'delivery' },
        },
        notification: {
          userId: targetUserId,
          type: 'user.role.updated',
          title: 'Account role updated',
          body: 'Your account role has been updated.',
          eventId: 'evt_tx_commit_1',
        },
      });

      expect(committed.adminGuardVersion).toBe(1);
      const afterCommitSettings = await getStoreSettingsLean();
      expect(afterCommitSettings?.adminGuardVersion).toBe(1);
      expect(await AuditLogModel.countDocuments({ operationKey: 'op_tx_commit_1' })).toBe(1);
      expect(await EventOutboxModel.countDocuments({ eventId: 'evt_tx_commit_1' })).toBe(1);
      expect(await NotificationModel.countDocuments({ eventId: 'evt_tx_commit_1' })).toBe(1);

      await expect(
        AuditLogModel.updateOne(
          { operationKey: 'op_tx_commit_1' },
          { $set: { reason: 'tampered' } },
        ).exec(),
      ).rejects.toThrow(/append-only/i);
    });

    it('enforces competing claim exclusion and future-due exclusion for both OperationJob and EventOutbox', async () => {
      const clock = createInjectedClock('2026-12-05T12:00:00.000Z');
      const orderId = new Types.ObjectId().toHexString();
      const attemptId = new Types.ObjectId().toHexString();

      const dueJob = await enqueueOperationJob({
        jobType: 'PaymentSessionCreate',
        operationKey: 'job_claim_due_1',
        aggregateType: 'Order',
        aggregateId: orderId,
        payload: {
          orderId,
          paymentAttemptId: attemptId,
          providerIdempotencyKey: 'idem_claim_due_1',
        },
        nextAttemptAt: clock.now(),
        maxAttempts: 5,
      });
      const futureJob = await enqueueOperationJob({
        jobType: 'MediaCleanup',
        operationKey: 'job_claim_future_1',
        aggregateType: 'GroceryItem',
        aggregateId: orderId,
        payload: { publicId: 'quickcart/items/future' },
        nextAttemptAt: new Date(clock.now().getTime() + 60_000),
        maxAttempts: 5,
      });

      const jobClaims = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          claimNextDueWork('operationjobs', {
            now: clock.now(),
            leaseDurationMs: 10_000,
            leaseToken: `worker_job_${idx}`,
          }),
        ),
      );
      const winningJobs = jobClaims.filter((doc) => doc !== null);
      expect(winningJobs).toHaveLength(1);
      expect(winningJobs[0]?._id.equals(dueJob.job._id)).toBe(true);
      expect(winningJobs[0]?.attemptCount).toBe(1);
      expect(winningJobs[0]?.status).toBe('Processing');

      const untouchedFutureJob = await OperationJobModel.findById(futureJob.job._id).lean().exec();
      expect(untouchedFutureJob?.status).toBe('Pending');
      expect(untouchedFutureJob?.attemptCount).toBe(0);

      // Repeat identical concurrency + future-due check for EventOutbox
      const dueEvent = await enqueueEventOutbox({
        eventId: 'evt_claim_due_1',
        eventType: 'order.created',
        aggregateType: 'Order',
        aggregateId: orderId,
        aggregateVersion: 0,
        audience: { kind: 'user', userIds: [attemptId] },
        payload: { status: 'Pending' },
        nextAttemptAt: clock.now(),
        maxAttempts: 5,
      });
      const futureEvent = await enqueueEventOutbox({
        eventId: 'evt_claim_future_1',
        eventType: 'order.confirmed',
        aggregateType: 'Order',
        aggregateId: orderId,
        aggregateVersion: 1,
        audience: { kind: 'user', userIds: [attemptId] },
        payload: { status: 'Confirmed' },
        nextAttemptAt: new Date(clock.now().getTime() + 60_000),
        maxAttempts: 5,
      });

      const eventClaims = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          claimNextDueWork('eventoutboxes', {
            now: clock.now(),
            leaseDurationMs: 10_000,
            leaseToken: `worker_evt_${idx}`,
          }),
        ),
      );
      const winningEvents = eventClaims.filter((doc) => doc !== null);
      expect(winningEvents).toHaveLength(1);
      expect(winningEvents[0]?._id.equals(dueEvent.event._id)).toBe(true);
      expect(winningEvents[0]?.attemptCount).toBe(1);

      const untouchedFutureEvent = await EventOutboxModel.findById(futureEvent.event._id)
        .lean()
        .exec();
      expect(untouchedFutureEvent?.status).toBe('Pending');
      expect(untouchedFutureEvent?.attemptCount).toBe(0);
    });

    it('recovers expired leases, rejects stale tokens, handles retry backoff and dead-letter exhaustion for OperationJob & EventOutbox', async () => {
      const clock = createInjectedClock('2026-12-05T14:00:00.000Z');
      const orderId = new Types.ObjectId().toHexString();
      const attemptId = new Types.ObjectId().toHexString();

      for (const target of ['operationjobs', 'eventoutboxes'] as const) {
        const activeId = new Types.ObjectId();
        if (target === 'operationjobs') {
          await enqueueOperationJob({
            jobType: 'PaymentReconcile',
            operationKey: `lease_primary_${target}`,
            aggregateType: 'Order',
            aggregateId: orderId,
            payload: { orderId, paymentAttemptId: attemptId },
            nextAttemptAt: clock.now(),
            maxAttempts: 3,
          });
          await enqueueOperationJob({
            jobType: 'MediaCleanup',
            operationKey: `lease_active_${target}`,
            aggregateType: 'GroceryItem',
            aggregateId: activeId.toHexString(),
            payload: { publicId: 'quickcart/active/keep' },
            nextAttemptAt: new Date(clock.now().getTime() + 2000),
            maxAttempts: 3,
          });
        } else {
          await enqueueEventOutbox({
            eventId: `lease_primary_${target}`,
            eventType: 'order.updated',
            aggregateType: 'Order',
            aggregateId: orderId,
            aggregateVersion: 1,
            audience: { kind: 'user', userIds: [attemptId] },
            payload: { status: 'Confirmed' },
            nextAttemptAt: clock.now(),
            maxAttempts: 3,
          });
          await enqueueEventOutbox({
            eventId: `lease_active_${target}`,
            eventType: 'order.updated',
            aggregateType: 'Order',
            aggregateId: activeId.toHexString(),
            aggregateVersion: 2,
            audience: { kind: 'user', userIds: [attemptId] },
            payload: { status: 'Preparing' },
            nextAttemptAt: new Date(clock.now().getTime() + 2000),
            maxAttempts: 3,
          });
        }

        // Worker 1 claims primary item with 5s lease
        const claim1 = await claimNextDueWork(target, {
          now: clock.now(),
          leaseDurationMs: 5000,
          leaseToken: `stale_token_${target}`,
        });
        expect(claim1?.attemptCount).toBe(1);

        // Advance 3s, claim active item (gets 10s lease -> expires at +13s)
        clock.advanceMs(3000);
        const activeClaim = await claimNextDueWork(target, {
          now: clock.now(),
          leaseDurationMs: 10_000,
          leaseToken: `active_token_${target}`,
        });
        expect(activeClaim).not.toBeNull();

        // Advance 3s (+6s total -> primary expired at +5s, active still valid until +13s)
        clock.advanceMs(3000);
        const recovery = await recoverExpiredLeases(target, {
          now: clock.now(),
          backoffConfig: { baseDelayMs: 1000, maxDelayMs: 5000, multiplier: 2, jitterRatio: 0 },
          jitterFn: () => 0,
        });
        expect(recovery.recoveredToRetry).toBe(1);
        expect(recovery.movedToDeadLetter).toBe(0);

        // Stale worker 1 tries both complete and fail with old token -> 0 docs modified!
        const staleComplete = await completeLeasedWork(target, {
          id: claim1!._id,
          leaseToken: `stale_token_${target}`,
          now: clock.now(),
        });
        expect(staleComplete.completed).toBe(false);
        expect(staleComplete.modifiedCount).toBe(0);

        const staleFail = await failLeasedWork(target, {
          id: claim1!._id,
          leaseToken: `stale_token_${target}`,
          errorCode: 'STALE_FAIL',
          retryable: true,
          now: clock.now(),
        });
        expect(staleFail.updated).toBe(false);
        expect(staleFail.modifiedCount).toBe(0);

        // Active non-expired lease was NOT hijacked
        const activeStillProcessing =
          target === 'operationjobs'
            ? await OperationJobModel.findById(activeClaim!._id).lean().exec()
            : await EventOutboxModel.findById(activeClaim!._id).lean().exec();
        expect(activeStillProcessing?.status).toBe('Processing');
        expect(activeStillProcessing?.leaseToken).toBe(`active_token_${target}`);

        // Complete active item cleanly
        const activeDone = await completeLeasedWork(target, {
          id: activeClaim!._id,
          leaseToken: `active_token_${target}`,
          now: clock.now(),
        });
        expect(activeDone.completed).toBe(true);

        // Advance past backoff of recovered item, Worker 2 claims + fails once retryably -> Retry
        clock.advanceMs(2000);
        const retryRun =
          target === 'operationjobs'
            ? await processNextOperationJob({
                nowFn: clock.now,
                backoffConfig: {
                  baseDelayMs: 1000,
                  maxDelayMs: 5000,
                  multiplier: 2,
                  jitterRatio: 0,
                },
                jitterFn: () => 0,
                handler: () =>
                  Promise.reject(
                    new WorkExecutionError('Simulated provider timeout', 'PROVIDER_TIMEOUT', true),
                  ),
              })
            : await processNextEventOutbox({
                nowFn: clock.now,
                backoffConfig: {
                  baseDelayMs: 1000,
                  maxDelayMs: 5000,
                  multiplier: 2,
                  jitterRatio: 0,
                },
                jitterFn: () => 0,
                handler: () =>
                  Promise.reject(
                    new WorkExecutionError('Simulated broker timeout', 'BROKER_TIMEOUT', true),
                  ),
              });
        expect(retryRun.outcome).toBe('Retry');
        expect(retryRun.attemptCount).toBe(2);

        // Advance past 2000ms backoff, Worker 3 claims attempt 3 (maxAttempts=3) & fails -> DeadLetter!
        clock.advanceMs(3000);
        const deadRun =
          target === 'operationjobs'
            ? await processNextOperationJob({
                nowFn: clock.now,
                handler: () =>
                  Promise.reject(new WorkExecutionError('Still failing', 'STILL_FAILING', true)),
              })
            : await processNextEventOutbox({
                nowFn: clock.now,
                handler: () =>
                  Promise.reject(new WorkExecutionError('Still failing', 'STILL_FAILING', true)),
              });
        expect(deadRun.outcome).toBe('DeadLetter');
        expect(deadRun.attemptCount).toBe(3);

        // Terminal / DeadLetter rows are never re-claimed or re-recovered
        const afterDeadClaim = await claimNextDueWork(target, { now: clock.advanceMs(100_000) });
        expect(afterDeadClaim).toBeNull();
        const afterDeadSweep = await runDurableLeaseRecoverySweep({ now: clock.now() });
        expect(afterDeadSweep.operationJobs.scanned).toBe(0);
        expect(afterDeadSweep.eventOutbox.scanned).toBe(0);
      }
    });

    it('executes test-only worker handler via realtime DurableWorker and respects deduplication & Stage 00 open idempotency notice', async () => {
      const orderId = new Types.ObjectId().toHexString();
      const attemptId = new Types.ObjectId().toHexString();
      const userIdA = new Types.ObjectId().toHexString();
      const userIdB = new Types.ObjectId().toHexString();

      // Unique Notification dedupe per (userId, eventId, type)
      const firstNotice = await createNotificationIdempotent({
        userId: userIdA,
        type: 'order.confirmed',
        title: 'Order confirmed',
        body: 'Order has been confirmed.',
        resourceType: 'Order',
        resourceId: orderId,
        eventId: 'evt_notice_dedupe_1',
        readAt: null,
      });
      const dupNotice = await createNotificationIdempotent({
        userId: userIdA,
        type: 'order.confirmed',
        title: 'Order confirmed duplicate',
        body: 'Duplicate attempt.',
        resourceType: 'Order',
        resourceId: orderId,
        eventId: 'evt_notice_dedupe_1',
        readAt: null,
      });
      const otherUserNotice = await createNotificationIdempotent({
        userId: userIdB,
        type: 'order.confirmed',
        title: 'Order confirmed',
        body: 'Other recipient.',
        resourceType: 'Order',
        resourceId: orderId,
        eventId: 'evt_notice_dedupe_1',
        readAt: null,
      });

      expect(firstNotice.created).toBe(true);
      expect(dupNotice.created).toBe(false);
      expect(dupNotice.deduplicated).toBe(true);
      expect(dupNotice.notification._id.equals(firstNotice.notification._id)).toBe(true);
      expect(otherUserNotice.created).toBe(true);

      // Unique operationKey & eventId dedupe across OperationJob, EventOutbox, AuditLog
      const job1 = await enqueueOperationJob({
        jobType: 'RefundSubmit',
        operationKey: 'op_dedupe_key_1',
        aggregateType: 'Refund',
        aggregateId: attemptId,
        payload: {
          refundId: attemptId,
          orderId,
          paymentAttemptId: attemptId,
          providerIdempotencyKey: 'refund_idem_1',
          providerOperationVersion: 1,
        },
      });
      const job1Replay = await enqueueOperationJob({
        jobType: 'RefundSubmit',
        operationKey: 'op_dedupe_key_1',
        aggregateType: 'Refund',
        aggregateId: attemptId,
        payload: {
          refundId: attemptId,
          orderId,
          paymentAttemptId: attemptId,
          providerIdempotencyKey: 'refund_idem_1',
          providerOperationVersion: 1,
        },
      });
      expect(job1.created).toBe(true);
      expect(job1Replay.deduplicated).toBe(true);

      const outbox1 = await enqueueEventOutbox({
        eventId: 'evt_worker_1',
        eventType: 'order.confirmed',
        aggregateType: 'Order',
        aggregateId: orderId,
        aggregateVersion: 1,
        audience: { kind: 'user', userIds: [userIdA] },
        payload: { orderId },
      });
      const outbox1Replay = await enqueueEventOutbox({
        eventId: 'evt_worker_1',
        eventType: 'order.confirmed',
        aggregateType: 'Order',
        aggregateId: orderId,
        aggregateVersion: 1,
        audience: { kind: 'user', userIds: [userIdA] },
        payload: { orderId },
      });
      expect(outbox1.created).toBe(true);
      expect(outbox1Replay.deduplicated).toBe(true);

      const audit1 = await appendAuditLog({
        actorType: 'System',
        actorId: null,
        action: 'refund.queued',
        entityType: 'Refund',
        entityId: attemptId,
        correlationId: 'corr_dedupe_1',
        operationKey: 'audit_dedupe_1',
      });
      const audit1Replay = await appendAuditLog({
        actorType: 'System',
        actorId: null,
        action: 'refund.queued',
        entityType: 'Refund',
        entityId: attemptId,
        correlationId: 'corr_dedupe_1',
        operationKey: 'audit_dedupe_1',
      });
      expect(audit1.created).toBe(true);
      expect(audit1Replay.deduplicated).toBe(true);

      // Run realtime DurableWorker with explicit test-only handlers outside any DB tx
      let txActiveInsideJobHandler = false;
      let txActiveInsideOutboxHandler = false;
      const worker = createDurableWorker({
        mongodbUri: LIVE_MONGODB_URI,
        logger: createRealtimeLogger('error'),
        handlers: {
          onOperationJob: async (_job, context) => {
            txActiveInsideJobHandler = await withTransaction((session) =>
              Promise.resolve(session.inTransaction()),
            );
            await context.renewLease();
          },
          onEventOutbox: async () => {
            txActiveInsideOutboxHandler = await withTransaction((session) =>
              Promise.resolve(session.inTransaction()),
            );
          },
        },
      });

      worker.start();
      const tick = await worker.runOnce();
      await worker.stop();

      expect(tick.operationJobsProcessed).toBe(1);
      expect(tick.eventOutboxProcessed).toBe(1);
      expect(txActiveInsideJobHandler).toBe(true);
      expect(txActiveInsideOutboxHandler).toBe(true);

      const completedJob = await OperationJobModel.findById(job1.job._id).lean().exec();
      const completedEvent = await EventOutboxModel.findById(outbox1.event._id).lean().exec();
      expect(completedJob?.status).toBe('Completed');
      expect(completedEvent?.status).toBe('Completed');

      // Verify Stage 00 generic requestHash replay decision remains explicitly open (no 24th collection)
      expect(STAGE_00_IDEMPOTENCY_OPEN_DECISION.status).toBe('PENDING_OWNER_APPROVAL');
      const hashCheck = await compareCanonicalRequestHash(
        { a: 1, b: 2 },
        (await compareCanonicalRequestHash({ b: 2, a: 1 }, '')).computedHash,
      );
      expect(hashCheck.matches).toBe(true);
    });
  },
);
