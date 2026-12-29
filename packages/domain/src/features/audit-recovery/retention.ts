import type { Types } from 'mongoose';
import { RetentionJobPayloadSchema, type ImplementedCollectionName } from '@quickcart/contracts';
import {
  AccountTokenModel,
  UserSessionModel,
  appendAuditLog,
  type OperationJobAttrs,
} from '@quickcart/persistence';
import { WorkExecutionError } from '../../durable-work.js';

/**
 * Collections where retention deletion is explicitly safe under Stage 00 D-04
 * without deleting active reservations, unresolved financial obligations,
 * append-only AuditLog entries, or order/chat legal records.
 */
export const SAFE_STAGE_16_RETENTION_COLLECTIONS = new Set<ImplementedCollectionName>([
  'usersessions',
  'accounttokens',
]);

export interface RetentionCleanupResult {
  outcome: 'completed' | 'dry_run_skipped';
  targetCollection: ImplementedCollectionName;
  deletedCount: number;
  cutoffBeforeIso: string;
}

/**
 * Pure policy gate ensuring Retention jobs NEVER delete live reservations,
 * unresolved finance, append-only AuditLogs, or unapproved historical records
 * (Stage 00 decision D-04 remains pending owner approval for chat/audit/financial purge).
 */
export function evaluateRetentionCollectionEligibility(
  targetCollection: ImplementedCollectionName,
  options: { allowApprovedExtendedRetention?: boolean } = {},
): { allowed: true } | { allowed: false; reason: string } {
  if (targetCollection === 'auditlogs') {
    return {
      allowed: false,
      reason: 'AuditLog records are append-only and must never be deleted by automated retention.',
    };
  }
  if (targetCollection === 'inventoryreservations') {
    return {
      allowed: false,
      reason: 'InventoryReservation records cannot be bulk-deleted by retention jobs.',
    };
  }
  if (
    targetCollection === 'orders' ||
    targetCollection === 'orderstatushistories' ||
    targetCollection === 'paymentattempts' ||
    targetCollection === 'refunds' ||
    targetCollection === 'inventorymovements' ||
    targetCollection === 'deliveryassignments'
  ) {
    return {
      allowed: false,
      reason: `Collection "${targetCollection}" contains financial or legal audit records governed by unapproved Stage 00 decision D-04.`,
    };
  }
  if (!SAFE_STAGE_16_RETENTION_COLLECTIONS.has(targetCollection)) {
    if (!options.allowApprovedExtendedRetention) {
      return {
        allowed: false,
        reason: `Automated retention for "${targetCollection}" is blocked pending Stage 00 D-04 policy approval.`,
      };
    }
  }
  return { allowed: true };
}

export async function runRetentionCleanupJob(
  job: OperationJobAttrs & { _id: Types.ObjectId },
  options: {
    now?: Date;
    correlationId: string;
    allowApprovedExtendedRetention?: boolean;
  },
): Promise<RetentionCleanupResult> {
  if (job.jobType !== 'Retention') {
    throw new WorkExecutionError(
      `Unsupported OperationJob type "${job.jobType}" for retention handler`,
      'UNSUPPORTED_JOB_TYPE',
      false,
    );
  }

  const parsed = RetentionJobPayloadSchema.safeParse(job.payload);
  if (!parsed.success) {
    throw new WorkExecutionError('Invalid Retention job payload', 'INVALID_JOB_PAYLOAD', false);
  }

  const { policyVersion, targetCollection, cutoffBeforeIso } = parsed.data;
  const cutoffDate = new Date(cutoffBeforeIso);
  if (Number.isNaN(cutoffDate.getTime())) {
    throw new WorkExecutionError(
      'Invalid Retention cutoff timestamp',
      'INVALID_JOB_PAYLOAD',
      false,
    );
  }

  const eligibility = evaluateRetentionCollectionEligibility(targetCollection, {
    allowApprovedExtendedRetention: options.allowApprovedExtendedRetention,
  });
  if (!eligibility.allowed) {
    throw new WorkExecutionError(eligibility.reason, 'RETENTION_POLICY_UNAPPROVED', false);
  }

  const now = options.now ?? new Date();
  const effectiveCutoff = cutoffDate.getTime() < now.getTime() ? cutoffDate : now;
  let deletedCount = 0;

  if (targetCollection === 'usersessions') {
    const res = await UserSessionModel.deleteMany({
      $or: [
        { expiresAt: { $lte: effectiveCutoff } },
        { revokedAt: { $ne: null, $lte: effectiveCutoff } },
      ],
    }).exec();
    deletedCount = res.deletedCount ?? 0;
  } else if (targetCollection === 'accounttokens') {
    const res = await AccountTokenModel.deleteMany({
      $or: [
        { expiresAt: { $lte: effectiveCutoff } },
        { consumedAt: { $ne: null, $lte: effectiveCutoff } },
        { revokedAt: { $ne: null, $lte: effectiveCutoff } },
      ],
    }).exec();
    deletedCount = res.deletedCount ?? 0;
  }

  await appendAuditLog({
    actorType: 'System',
    actorId: null,
    action: 'retention.executed',
    entityType: 'OperationJob',
    entityId: job._id.toHexString(),
    after: {
      policyVersion,
      kind: targetCollection,
      purgedCounts: { [targetCollection]: deletedCount },
      occurredAt: now.toISOString(),
    },
    reason: `Retention cleanup executed for ${targetCollection} (${deletedCount} expired transient records purged)`,
    correlationId: options.correlationId,
    operationKey: `retention:${job._id.toHexString()}:${job.attemptCount}`,
    occurredAt: now,
  }).catch(() => undefined);

  return {
    outcome: 'completed',
    targetCollection,
    deletedCount,
    cutoffBeforeIso: effectiveCutoff.toISOString(),
  };
}
