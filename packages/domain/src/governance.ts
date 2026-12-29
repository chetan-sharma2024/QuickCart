import type { Connection, Types } from 'mongoose';
import {
  STAGE_00_IDEMPOTENCY_OPEN_DECISION,
  computePayloadHash,
  type AggregateType,
  type AuditActorType,
  type EventAudience,
} from '@quickcart/contracts';
import {
  appendAuditLog,
  bumpAdminGuardVersion,
  createNotificationIdempotent,
  enqueueEventOutbox,
  withTransaction,
  type PersistenceSession,
} from '@quickcart/persistence';

export { STAGE_00_IDEMPOTENCY_OPEN_DECISION };

export interface RequestHashComparison {
  matches: boolean;
  computedHash: string;
}

/**
 * Pure helper aligning with ASD §2/§30 canonical payload hashing.
 * Note: Generic HTTP Idempotency-Key + requestHash replay persistence remains
 * pending Stage 00 owner approval (STAGE_00_IDEMPOTENCY_OPEN_DECISION).
 */
export async function compareCanonicalRequestHash(
  payload: unknown,
  expectedHash: string,
): Promise<RequestHashComparison> {
  const computedHash = await computePayloadHash(payload);
  return {
    matches: computedHash === expectedHash,
    computedHash,
  };
}

export interface CoordinatedAdminGuardMutationInput {
  actorType: AuditActorType;
  actorId: string | null;
  action: string;
  entityType: AggregateType;
  entityId: string;
  reason?: string;
  correlationId: string;
  operationKey: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  outboxEvent?: {
    eventId: string;
    eventType: string;
    audience: EventAudience;
    payload: Record<string, unknown>;
  };
  notification?: {
    userId: string;
    type: string;
    title: string;
    body: string;
    eventId: string;
  };
  /**
   * Optional Stage 02 test/verification hook executed inside the transaction
   * after writes to prove full rollback on error.
   */
  afterWritesHook?: (session: PersistenceSession) => Promise<void>;
  connection?: Connection;
}

export interface CoordinatedAdminGuardMutationResult {
  adminGuardVersion: number;
  auditLogId: Types.ObjectId;
  outboxId?: Types.ObjectId;
  notificationId?: Types.ObjectId;
}

/**
 * Coordinates StoreSettings.adminGuardVersion serialization alongside
 * append-only AuditLog and optional EventOutbox / Notification writes inside a
 * single MongoDB replica-set transaction.
 */
export async function recordAdminGuardMutationTransaction(
  input: CoordinatedAdminGuardMutationInput,
): Promise<CoordinatedAdminGuardMutationResult> {
  return withTransaction(
    async (session) => {
      const updatedSettings = await bumpAdminGuardVersion(session, input.actorId);

      const auditResult = await appendAuditLog(
        {
          actorType: input.actorType,
          actorId: input.actorId,
          action: input.action,
          entityType: input.entityType,
          entityId: input.entityId,
          ...(input.before !== undefined ? { before: input.before } : {}),
          ...(input.after !== undefined ? { after: input.after } : {}),
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
          correlationId: input.correlationId,
          operationKey: input.operationKey,
        },
        session,
      );

      let outboxId: Types.ObjectId | undefined;
      if (input.outboxEvent) {
        const outboxResult = await enqueueEventOutbox(
          {
            eventId: input.outboxEvent.eventId,
            eventType: input.outboxEvent.eventType,
            aggregateType: input.entityType,
            aggregateId: input.entityId,
            aggregateVersion: updatedSettings.adminGuardVersion,
            audience: input.outboxEvent.audience,
            payload: input.outboxEvent.payload,
            status: 'Pending',
            attemptCount: 0,
            maxAttempts: 5,
            leaseUntil: null,
            leaseToken: null,
            processedAt: null,
          },
          session,
        );
        outboxId = outboxResult.event._id;
      }

      let notificationId: Types.ObjectId | undefined;
      if (input.notification) {
        const notificationResult = await createNotificationIdempotent(
          {
            userId: input.notification.userId,
            type: input.notification.type,
            title: input.notification.title,
            body: input.notification.body,
            resourceType: 'StoreSettings',
            resourceId: updatedSettings._id.toHexString(),
            eventId: input.notification.eventId,
            readAt: null,
          },
          session,
        );
        notificationId = notificationResult.notification._id;
      }

      if (input.afterWritesHook) {
        await input.afterWritesHook(session);
      }

      return {
        adminGuardVersion: updatedSettings.adminGuardVersion,
        auditLogId: auditResult.auditLog._id,
        ...(outboxId ? { outboxId } : {}),
        ...(notificationId ? { notificationId } : {}),
      };
    },
    input.connection ? { connection: input.connection } : undefined,
  );
}
