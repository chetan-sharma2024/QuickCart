import crypto from 'node:crypto';
import type { Types } from 'mongoose';
import {
  IdempotencyKeySchema,
  ObjectIdSchema,
  RecoveryItemDtoSchema,
  RecoveryQueueQuerySchema,
  RecoveryRetryInputSchema,
  RecoveryRetryKindSchema,
  RecoveryRetryResultDtoSchema,
  canonicalJsonStringify,
  type AggregateType,
  type PaginationMeta,
  type RecoveryAllowedAction,
  type RecoveryItemDto,
  type RecoveryRetryKind,
  type RecoveryRetryResultDto,
} from '@quickcart/contracts';
import {
  appendAuditLog,
  findAuditLogByOperationKey,
  findRecoveryWorkItemByKindAndId,
  queryRecoveryCollectionsSnapshot,
  requeueRecoveryWorkAtomic,
  withTransaction,
  type RecoveryRawCollectionsSnapshot,
  type RecoveryWorkRecord,
} from '@quickcart/persistence';
import { sharedOperationalMetrics } from '../../observability.js';
import { resolveStoreDisplayConfig } from '../catalog/actor.js';
import {
  assertActiveAdminForAuditRecovery,
  resolveUtcBoundsForCalendarRange,
} from './audit-service.js';
import {
  computeRecoveryFilterDigest,
  decodeRecoveryCursor,
  encodeRecoveryCursor,
  type DecodedRecoveryCursor,
} from './cursor.js';
import { AuditRecoveryDomainError } from './errors.js';

export interface RecoveryCommandContext {
  correlationId: string;
  idempotencyKey?: string | null;
  now?: Date;
}

export type RetryEligibilityEvaluation =
  | {
      retryable: true;
      nextMaxAttempts: number;
    }
  | {
      retryable: false;
      reasonCode: 'LEASE_ACTIVE' | 'NOT_RETRYABLE';
      message: string;
    };

const MAX_ATTEMPTS_CEILING = 50;

/**
 * Pure retry eligibility gate protecting active leased workers and completed items
 * while allowing DeadLetter/Retry/Pending/expired-Processing work items to extend
 * maxAttempts safely within the 1..50 schema ceiling.
 */
export function evaluateRecoveryWorkRetryEligibility(input: {
  status: string;
  attemptCount: number;
  maxAttempts: number;
  leaseUntil: Date | null | undefined;
  now: Date;
}): RetryEligibilityEvaluation {
  if (input.status === 'Completed') {
    return {
      retryable: false,
      reasonCode: 'NOT_RETRYABLE',
      message: 'Completed work items cannot be retried.',
    };
  }

  if (
    input.status === 'Processing' &&
    input.leaseUntil instanceof Date &&
    input.leaseUntil.getTime() > input.now.getTime()
  ) {
    return {
      retryable: false,
      reasonCode: 'LEASE_ACTIVE',
      message:
        'This work item holds an active worker lease. Wait until the lease expires before requeuing.',
    };
  }

  if (
    input.status !== 'Pending' &&
    input.status !== 'Retry' &&
    input.status !== 'DeadLetter' &&
    input.status !== 'Processing'
  ) {
    return {
      retryable: false,
      reasonCode: 'NOT_RETRYABLE',
      message: `Work item in status "${input.status}" cannot be retried.`,
    };
  }

  if (input.attemptCount >= MAX_ATTEMPTS_CEILING) {
    return {
      retryable: false,
      reasonCode: 'NOT_RETRYABLE',
      message: `Work item reached the maximum ${MAX_ATTEMPTS_CEILING}-attempt operational ceiling.`,
    };
  }

  const nextMaxAttempts =
    input.status === 'DeadLetter' || input.attemptCount >= input.maxAttempts
      ? Math.min(MAX_ATTEMPTS_CEILING, Math.max(input.maxAttempts + 1, input.attemptCount + 1))
      : Math.min(MAX_ATTEMPTS_CEILING, Math.max(1, input.maxAttempts));

  return {
    retryable: true,
    nextMaxAttempts,
  };
}

function compareRecoverySortTupleDesc(
  a: { ts: number; kind: string; id: string },
  b: { ts: number; kind: string; id: string },
): number {
  if (a.ts !== b.ts) {
    return b.ts - a.ts;
  }
  if (a.kind !== b.kind) {
    return a.kind < b.kind ? 1 : -1;
  }
  if (a.id !== b.id) {
    return a.id < b.id ? 1 : -1;
  }
  return 0;
}

export function sortAndPaginateRecoveryItems(
  items: ReadonlyArray<RecoveryItemDto>,
  options: {
    cursor?: DecodedRecoveryCursor;
    limit: number;
    filterDigest: string;
  },
): { items: RecoveryItemDto[]; meta: PaginationMeta } {
  const decorated = items
    .map((item) => ({
      item,
      ts: Date.parse(item.occurredAt),
      kind: item.kind,
      id: item.id,
    }))
    .sort(compareRecoverySortTupleDesc);

  const filtered = options.cursor
    ? decorated.filter((entry) => {
        const c = options.cursor!;
        if (entry.ts < c.ts) return true;
        if (entry.ts > c.ts) return false;
        if (entry.kind < c.kind) return true;
        if (entry.kind > c.kind) return false;
        return entry.id < c.id;
      })
    : decorated;

  const hasMore = filtered.length > options.limit;
  const pageEntries = hasMore ? filtered.slice(0, options.limit) : filtered;
  const lastEntry = pageEntries[pageEntries.length - 1];

  return {
    items: pageEntries.map((entry) => entry.item),
    meta: {
      nextCursor:
        hasMore && lastEntry
          ? encodeRecoveryCursor(
              { ts: lastEntry.ts, kind: lastEntry.kind, id: lastEntry.id },
              options.filterDigest,
            )
          : null,
      limit: options.limit,
    },
  };
}

function extractOrderIdFromJobPayload(
  aggregateType: AggregateType,
  aggregateId: Types.ObjectId,
  payload: Record<string, unknown>,
): string | undefined {
  if (aggregateType === 'Order') {
    return aggregateId.toHexString();
  }
  const rawOrderId = payload['orderId'];
  if (typeof rawOrderId === 'string' && ObjectIdSchema.safeParse(rawOrderId).success) {
    return rawOrderId;
  }
  return undefined;
}

export function buildRecoveryItemsFromSnapshot(
  snapshot: RecoveryRawCollectionsSnapshot,
  now: Date,
): RecoveryItemDto[] {
  const items: RecoveryItemDto[] = [];

  for (const job of snapshot.operationJobs) {
    const orderId = extractOrderIdFromJobPayload(job.aggregateType, job.aggregateId, job.payload);
    const order = orderId ? snapshot.ordersById.get(orderId) : undefined;
    const eligibility = evaluateRecoveryWorkRetryEligibility({
      status: job.status,
      attemptCount: job.attemptCount,
      maxAttempts: job.maxAttempts,
      leaseUntil: job.leaseUntil,
      now,
    });
    const leaseActive =
      job.status === 'Processing' &&
      job.leaseUntil instanceof Date &&
      job.leaseUntil.getTime() > now.getTime();
    const allowedActions: RecoveryAllowedAction[] = [];
    if (eligibility.retryable) {
      allowedActions.push('retry_work');
    }
    let deepLink = '/admin/orders';
    if (job.jobType === 'RefundSubmit' || job.jobType === 'RefundReconcile') {
      deepLink = '/admin/refunds';
      allowedActions.push('inspect_payment');
    } else if (job.jobType === 'PaymentSessionCreate' || job.jobType === 'PaymentReconcile') {
      deepLink = '/admin/payments';
      allowedActions.push('inspect_payment');
    } else if (orderId) {
      deepLink = `/admin/orders/${orderId}`;
      allowedActions.push('inspect_order');
    }

    items.push(
      RecoveryItemDtoSchema.parse({
        id: job._id.toHexString(),
        kind: 'job',
        category: 'operation_job',
        collection: 'operationjobs',
        aggregateType: job.aggregateType,
        aggregateId: job.aggregateId.toHexString(),
        title: `OperationJob · ${job.jobType}`,
        summary: `Job ${job.jobType} is ${job.status} (${job.attemptCount}/${job.maxAttempts} attempts)${job.lastErrorCode ? ` · ${job.lastErrorCode}` : ''}.`,
        status: job.status,
        retryable: eligibility.retryable,
        allowedActions,
        jobType: job.jobType,
        attemptCount: job.attemptCount,
        maxAttempts: job.maxAttempts,
        ...(job.lastErrorCode ? { lastErrorCode: job.lastErrorCode } : {}),
        nextAttemptAt: job.nextAttemptAt.toISOString(),
        leaseUntil: job.leaseUntil ? job.leaseUntil.toISOString() : null,
        leaseActive,
        occurredAt: (job.updatedAt ?? job.createdAt ?? job.nextAttemptAt).toISOString(),
        ...(orderId ? { orderId } : {}),
        ...(order?.orderNumber ? { orderNumber: order.orderNumber } : {}),
        deepLink,
        resolvedAt: job.resolvedAt ? job.resolvedAt.toISOString() : null,
        resolvedBy: job.resolvedBy ? job.resolvedBy.toHexString() : null,
        ...(job.resolutionReason ? { resolutionReason: job.resolutionReason } : {}),
      }),
    );
  }

  for (const ev of snapshot.eventOutboxes) {
    const orderId = ev.aggregateType === 'Order' ? ev.aggregateId.toHexString() : undefined;
    const order = orderId ? snapshot.ordersById.get(orderId) : undefined;
    const eligibility = evaluateRecoveryWorkRetryEligibility({
      status: ev.status,
      attemptCount: ev.attemptCount,
      maxAttempts: ev.maxAttempts,
      leaseUntil: ev.leaseUntil,
      now,
    });
    const leaseActive =
      ev.status === 'Processing' &&
      ev.leaseUntil instanceof Date &&
      ev.leaseUntil.getTime() > now.getTime();
    const allowedActions: RecoveryAllowedAction[] = [];
    if (eligibility.retryable) {
      allowedActions.push('retry_work');
    }
    if (orderId) {
      allowedActions.push('inspect_order');
    }

    items.push(
      RecoveryItemDtoSchema.parse({
        id: ev._id.toHexString(),
        kind: 'outbox',
        category: 'event_outbox',
        collection: 'eventoutboxes',
        aggregateType: ev.aggregateType,
        aggregateId: ev.aggregateId.toHexString(),
        title: `EventOutbox · ${ev.eventType}`,
        summary: `Outbox event ${ev.eventType} is ${ev.status} (${ev.attemptCount}/${ev.maxAttempts} attempts)${ev.lastErrorCode ? ` · ${ev.lastErrorCode}` : ''}.`,
        status: ev.status,
        retryable: eligibility.retryable,
        allowedActions,
        eventType: ev.eventType,
        attemptCount: ev.attemptCount,
        maxAttempts: ev.maxAttempts,
        ...(ev.lastErrorCode ? { lastErrorCode: ev.lastErrorCode } : {}),
        nextAttemptAt: ev.nextAttemptAt.toISOString(),
        leaseUntil: ev.leaseUntil ? ev.leaseUntil.toISOString() : null,
        leaseActive,
        occurredAt: (ev.updatedAt ?? ev.createdAt ?? ev.nextAttemptAt).toISOString(),
        ...(orderId ? { orderId } : {}),
        ...(order?.orderNumber ? { orderNumber: order.orderNumber } : {}),
        ...(orderId ? { deepLink: `/admin/orders/${orderId}` } : {}),
        resolvedAt: ev.resolvedAt ? ev.resolvedAt.toISOString() : null,
        resolvedBy: ev.resolvedBy ? ev.resolvedBy.toHexString() : null,
        ...(ev.resolutionReason ? { resolutionReason: ev.resolutionReason } : {}),
      }),
    );
  }

  for (const wh of snapshot.webhookEvents) {
    const orderId = wh.orderId ? wh.orderId.toHexString() : undefined;
    const order = orderId ? snapshot.ordersById.get(orderId) : undefined;
    const eligibility = evaluateRecoveryWorkRetryEligibility({
      status: wh.status,
      attemptCount: wh.attemptCount,
      maxAttempts: wh.maxAttempts,
      leaseUntil: wh.leaseUntil,
      now,
    });
    const leaseActive =
      wh.status === 'Processing' &&
      wh.leaseUntil instanceof Date &&
      wh.leaseUntil.getTime() > now.getTime();
    const allowedActions: RecoveryAllowedAction[] = [];
    if (eligibility.retryable) {
      allowedActions.push('retry_work');
    }
    allowedActions.push(wh.refundId ? 'retry_refund' : 'inspect_payment');

    items.push(
      RecoveryItemDtoSchema.parse({
        id: wh._id.toHexString(),
        kind: 'webhook',
        category: 'webhook_event',
        collection: 'webhookevents',
        aggregateType: 'WebhookEvent',
        aggregateId: wh._id.toHexString(),
        title: `Stripe Webhook · ${wh.eventType}`,
        summary: `Webhook ${wh.eventType} is ${wh.status} (${wh.attemptCount}/${wh.maxAttempts} attempts)${wh.lastErrorCode ? ` · ${wh.lastErrorCode}` : ''}.`,
        status: wh.status,
        retryable: eligibility.retryable,
        allowedActions,
        eventType: wh.eventType,
        attemptCount: wh.attemptCount,
        maxAttempts: wh.maxAttempts,
        ...(wh.lastErrorCode ? { lastErrorCode: wh.lastErrorCode } : {}),
        nextAttemptAt: wh.nextAttemptAt.toISOString(),
        leaseUntil: wh.leaseUntil ? wh.leaseUntil.toISOString() : null,
        leaseActive,
        occurredAt: wh.receivedAt.toISOString(),
        ...(orderId ? { orderId } : {}),
        ...(order?.orderNumber ? { orderNumber: order.orderNumber } : {}),
        deepLink: wh.refundId ? '/admin/refunds' : '/admin/payments',
        resolvedAt: wh.resolvedAt ? wh.resolvedAt.toISOString() : null,
        resolvedBy: wh.resolvedBy ? wh.resolvedBy.toHexString() : null,
        ...(wh.resolutionReason ? { resolutionReason: wh.resolutionReason } : {}),
        version: wh.version,
      }),
    );
  }

  for (const attempt of snapshot.paymentAttempts) {
    const orderId = attempt.orderId.toHexString();
    const order = snapshot.ordersById.get(orderId);
    const category =
      attempt.status === 'Expired'
        ? 'payment_expired'
        : attempt.status === 'Failed'
          ? 'payment_failed'
          : 'payment_mismatch';

    items.push(
      RecoveryItemDtoSchema.parse({
        id: attempt._id.toHexString(),
        kind: 'payment',
        category,
        collection: 'paymentattempts',
        aggregateType: 'PaymentAttempt',
        aggregateId: attempt._id.toHexString(),
        title: `PaymentAttempt · ${attempt.status}`,
        summary: `${attempt.method.toUpperCase()} attempt #${attempt.attemptNumber} is ${attempt.status}${attempt.failureReason ? ` (${attempt.failureReason})` : ''}. Reconcile in Payments ledger.`,
        status: attempt.status,
        retryable: false,
        allowedActions: ['inspect_payment', 'reconcile_payment'],
        ...(attempt.failureCode ? { lastErrorCode: attempt.failureCode } : {}),
        ...(attempt.failureReason ? { failureReason: attempt.failureReason } : {}),
        leaseActive: false,
        occurredAt: (attempt.updatedAt ?? attempt.createdAt ?? now).toISOString(),
        orderId,
        ...(order?.orderNumber ? { orderNumber: order.orderNumber } : {}),
        deepLink: '/admin/payments',
        version: attempt.version,
      }),
    );
  }

  for (const refund of snapshot.refunds) {
    const orderId = refund.orderId.toHexString();
    const order = snapshot.ordersById.get(orderId);
    const category = refund.status === 'RefundFailed' ? 'refund_failed' : 'refund_pending';

    items.push(
      RecoveryItemDtoSchema.parse({
        id: refund._id.toHexString(),
        kind: 'refund',
        category,
        collection: 'refunds',
        aggregateType: 'Refund',
        aggregateId: refund._id.toHexString(),
        title: `Refund Obligation · ${refund.status}`,
        summary: `${refund.reasonType} refund (${refund.amountMinor} minor) is ${refund.status}${refund.failureReason ? `: ${refund.failureReason}` : '.'}`,
        status: refund.status,
        retryable: false,
        allowedActions: refund.status === 'RefundFailed' ? ['retry_refund'] : ['inspect_payment'],
        ...(refund.failureCode ? { lastErrorCode: refund.failureCode } : {}),
        ...(refund.failureReason ? { failureReason: refund.failureReason } : {}),
        leaseActive: false,
        occurredAt: (refund.updatedAt ?? refund.createdAt ?? now).toISOString(),
        orderId,
        ...(order?.orderNumber ? { orderNumber: order.orderNumber } : {}),
        deepLink: '/admin/refunds',
        version: refund.version,
      }),
    );
  }

  for (const reservation of snapshot.overdueReservations) {
    const orderId = reservation.orderId.toHexString();
    const order = snapshot.ordersById.get(orderId);

    items.push(
      RecoveryItemDtoSchema.parse({
        id: reservation._id.toHexString(),
        kind: 'reservation',
        category: 'reservation_overdue',
        collection: 'inventoryreservations',
        aggregateType: 'InventoryReservation',
        aggregateId: reservation._id.toHexString(),
        title: 'Overdue InventoryReservation',
        summary: `Active stock reservation expired at ${reservation.expiresAt.toISOString()} and awaits expiry sweep.`,
        status: 'Expired',
        retryable: false,
        allowedActions: ['inspect_order'],
        leaseActive: false,
        occurredAt: reservation.expiresAt.toISOString(),
        orderId,
        ...(order?.orderNumber ? { orderNumber: order.orderNumber } : {}),
        deepLink: `/admin/orders/${orderId}`,
        version: reservation.version,
      }),
    );
  }

  const heldOrderIds = new Set<string>();
  for (const assignment of snapshot.assignments) {
    const orderId = assignment.orderId.toHexString();
    const order = snapshot.ordersById.get(orderId);
    const isCustodyHeld = assignment.status === 'Failed' && assignment.custodyStatus === 'Held';
    if (isCustodyHeld) {
      heldOrderIds.add(orderId);
    }

    items.push(
      RecoveryItemDtoSchema.parse({
        id: assignment._id.toHexString(),
        kind: isCustodyHeld ? 'custody' : 'assignment',
        category: isCustodyHeld ? 'delivery_custody_held' : 'assignment_expired',
        collection: 'deliveryassignments',
        aggregateType: 'DeliveryAssignment',
        aggregateId: assignment._id.toHexString(),
        title: isCustodyHeld
          ? `Held Custody · Attempt #${assignment.attemptNumber}`
          : `Expired Dispatch Offer · Attempt #${assignment.attemptNumber}`,
        summary: isCustodyHeld
          ? `Failed delivery still holds courier custody (${assignment.failureReasonType ?? 'Other'}). Resolve disposition before retrying or cancelling.`
          : 'Courier dispatch offer expired unclaimed and requires dispatch inspection.',
        status: isCustodyHeld ? 'Held' : assignment.status,
        retryable: false,
        allowedActions: isCustodyHeld
          ? ['resolve_custody', 'inspect_dispatch']
          : ['inspect_dispatch'],
        ...(assignment.failureReason ? { failureReason: assignment.failureReason } : {}),
        leaseActive: false,
        occurredAt: (
          assignment.updatedAt ??
          assignment.failedAt ??
          assignment.expiresAt
        ).toISOString(),
        orderId,
        ...(order?.orderNumber ? { orderNumber: order.orderNumber } : {}),
        deepLink: isCustodyHeld ? '/admin/dispatch/failures' : '/admin/dispatch',
        version: assignment.version,
      }),
    );
  }

  for (const failedOrder of snapshot.deliveryFailedOrders) {
    const orderId = failedOrder._id.toHexString();
    if (heldOrderIds.has(orderId)) {
      continue;
    }

    items.push(
      RecoveryItemDtoSchema.parse({
        id: orderId,
        kind: 'custody',
        category: 'delivery_custody_held',
        collection: 'orders',
        aggregateType: 'Order',
        aggregateId: orderId,
        title: `Failed Delivery Order · ${failedOrder.orderNumber}`,
        summary: 'Order is in DeliveryFailed state awaiting admin failure resolution.',
        status: 'Held',
        retryable: false,
        allowedActions: ['resolve_custody', 'inspect_order'],
        leaseActive: false,
        occurredAt: (failedOrder.updatedAt ?? failedOrder.createdAt ?? now).toISOString(),
        orderId,
        orderNumber: failedOrder.orderNumber,
        deepLink: '/admin/dispatch/failures',
        version: failedOrder.version,
      }),
    );
  }

  return items;
}

function throwInvalidRecoveryQuery(
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): never {
  const isDateIssue = issues.some((issue) => issue.path[0] === 'from' || issue.path[0] === 'to');
  const code = isDateIssue ? 'DATE_RANGE_INVALID' : 'FILTER_INVALID';
  throw new AuditRecoveryDomainError({
    httpStatus: 400,
    code,
    message: isDateIssue
      ? 'Recovery date range query parameters are invalid.'
      : 'Recovery query parameters are invalid.',
    details: issues.map((issue) => ({
      field: issue.path.map(String).join('.'),
      code,
      message: issue.message,
    })),
  });
}

/**
 * API-074 GET /api/admin/recovery
 * Lists recoverable work items and unresolved operational anomalies across all 9
 * Stage 16 failure categories using existing collections only.
 */
export async function listAdminRecoveryQueueService(
  adminId: string,
  rawQuery: unknown,
  ctx: { now?: Date } = {},
): Promise<{ items: RecoveryItemDto[]; meta: PaginationMeta }> {
  await assertActiveAdminForAuditRecovery(adminId);

  const parsedQuery = RecoveryQueueQuerySchema.safeParse(rawQuery ?? {});
  if (!parsedQuery.success) {
    throwInvalidRecoveryQuery(parsedQuery.error.issues);
  }
  const query = parsedQuery.data;
  const now = ctx.now ?? new Date();

  const store = await resolveStoreDisplayConfig();
  const bounds = resolveUtcBoundsForCalendarRange(query.from, query.to, store.timeZone);

  const filterDigest = computeRecoveryFilterDigest({
    kind: query.kind,
    status: query.status,
    from: query.from ?? null,
    to: query.to ?? null,
    limit: query.limit,
  });

  const cursor = query.cursor ? decodeRecoveryCursor(query.cursor, filterDigest) : undefined;

  const snapshot = await queryRecoveryCollectionsSnapshot({
    kind: query.kind,
    status: query.status,
    ...(bounds.startUtc ? { fromUtc: bounds.startUtc } : {}),
    ...(bounds.endUtc ? { toUtc: bounds.endUtc } : {}),
    now,
    perCollectionLimit: Math.max(50, query.limit * 2),
  });

  const projected = buildRecoveryItemsFromSnapshot(snapshot, now).filter((item) => {
    if (query.kind !== 'all' && item.kind !== query.kind) {
      return false;
    }
    if (query.status !== 'all' && item.status !== query.status) {
      return false;
    }
    return true;
  });

  return sortAndPaginateRecoveryItems(projected, {
    ...(cursor ? { cursor } : {}),
    limit: query.limit,
    filterDigest,
  });
}

function shortStableDigest(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 24);
}

function getRecoveryAggregateType(kind: RecoveryRetryKind): AggregateType {
  if (kind === 'job') return 'OperationJob';
  if (kind === 'outbox') return 'EventOutbox';
  return 'WebhookEvent';
}

/**
 * API-075 POST /api/admin/recovery/:kind/:id/retry (202 Accepted)
 * Safely requeues failed/dead-letter/expired-lease OperationJob, EventOutbox, or WebhookEvent
 * items, preserving original `operationKey` / `providerIdempotencyKey`, protecting active leases,
 * enforcing HTTP `Idempotency-Key` replay/conflict semantics, and recording `AuditLog`.
 */
export async function retryAdminRecoveryWorkService(
  adminId: string,
  rawKind: string,
  rawId: string,
  rawInput: unknown,
  ctx: RecoveryCommandContext,
): Promise<{ result: RecoveryRetryResultDto; replayed: boolean }> {
  const keyCheck = IdempotencyKeySchema.safeParse(ctx.idempotencyKey?.trim() ?? '');
  if (!keyCheck.success) {
    throw new AuditRecoveryDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: 'A valid Idempotency-Key header is required for recovery retry requests.',
      details: [
        {
          field: 'Idempotency-Key',
          code: 'VALIDATION_ERROR',
          message: 'Provide a unique Idempotency-Key header (8-128 safe ASCII characters).',
        },
      ],
    });
  }
  const idempotencyKey = keyCheck.data;

  const parsedKind = RecoveryRetryKindSchema.safeParse(rawKind);
  if (!parsedKind.success) {
    throw new AuditRecoveryDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: `Unsupported recovery target kind "${rawKind}". Allowed values: job, outbox, webhook.`,
      details: [
        {
          field: 'kind',
          code: 'VALIDATION_ERROR',
          message: 'Recovery retry kind must be one of: job, outbox, webhook.',
        },
      ],
    });
  }
  const kind = parsedKind.data;

  const parsedId = ObjectIdSchema.safeParse(rawId);
  if (!parsedId.success) {
    throw new AuditRecoveryDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Recovery work item not found.',
    });
  }
  const idHex = parsedId.data;

  const input = RecoveryRetryInputSchema.parse(rawInput);
  const requestHash = crypto
    .createHash('sha256')
    .update(canonicalJsonStringify({ kind, id: idHex, reason: input.reason }), 'utf8')
    .digest('hex');
  const now = ctx.now ?? new Date();

  let output: { result: RecoveryRetryResultDto; replayed: boolean } | undefined;

  await withTransaction(async (session) => {
    const admin = await assertActiveAdminForAuditRecovery(adminId, session);
    const auditOperationKey = `recovery-retry:${kind}:${idHex}:${shortStableDigest(
      `${admin._id.toHexString()}:${idempotencyKey}`,
    )}`;

    const existingReplay = await findAuditLogByOperationKey(auditOperationKey, session);
    if (existingReplay) {
      const storedHash =
        existingReplay.after && typeof existingReplay.after['requestHash'] === 'string'
          ? existingReplay.after['requestHash']
          : null;
      const storedResult = existingReplay.after?.['result'];
      if (
        !storedHash ||
        storedHash !== requestHash ||
        !storedResult ||
        typeof storedResult !== 'object' ||
        Array.isArray(storedResult)
      ) {
        throw new AuditRecoveryDomainError({
          httpStatus: 409,
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'This Idempotency-Key was already used with a different recovery retry payload.',
        });
      }

      output = {
        result: RecoveryRetryResultDtoSchema.parse({
          ...(storedResult as Record<string, unknown>),
          auditLogId: existingReplay._id.toHexString(),
        }),
        replayed: true,
      };
      return;
    }

    const existing = await findRecoveryWorkItemByKindAndId(kind, idHex, session);
    if (!existing) {
      throw new AuditRecoveryDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Recovery work item not found.',
      });
    }

    const eligibility = evaluateRecoveryWorkRetryEligibility({
      status: existing.record.status,
      attemptCount: existing.record.attemptCount,
      maxAttempts: existing.record.maxAttempts,
      leaseUntil: existing.record.leaseUntil,
      now,
    });

    if (!eligibility.retryable) {
      throw new AuditRecoveryDomainError({
        httpStatus: 409,
        code: eligibility.reasonCode,
        message: eligibility.message,
      });
    }

    const updated = await requeueRecoveryWorkAtomic({
      kind,
      id: existing.record._id,
      nextMaxAttempts: eligibility.nextMaxAttempts,
      adminId: admin._id,
      reason: input.reason,
      now,
      session,
    });

    if (!updated) {
      throw new AuditRecoveryDomainError({
        httpStatus: 409,
        code: 'LEASE_ACTIVE',
        message: 'Work item state changed concurrently or acquired an active worker lease.',
      });
    }

    const baseResult = {
      kind,
      id: idHex,
      status: updated.record.status,
      maxAttempts: updated.record.maxAttempts,
      nextAttemptAt: updated.record.nextAttemptAt.toISOString(),
      resolvedAt: now.toISOString(),
      resolvedBy: admin._id.toHexString(),
      resolutionReason: input.reason,
    };

    const auditRes = await appendAuditLog(
      {
        actorType: 'User',
        actorId: admin._id.toHexString(),
        action: 'recovery.work_retried',
        entityType: getRecoveryAggregateType(kind),
        entityId: idHex,
        before: {
          kind,
          status: existing.record.status,
          attemptCount: existing.record.attemptCount,
          maxAttempts: existing.record.maxAttempts,
          ...(existing.record.lastErrorCode
            ? { lastErrorCode: existing.record.lastErrorCode }
            : {}),
        },
        after: {
          kind,
          status: updated.record.status,
          attemptCount: updated.record.attemptCount,
          maxAttempts: updated.record.maxAttempts,
          nextAttemptAt: updated.record.nextAttemptAt.toISOString(),
          resolvedAt: now.toISOString(),
          resolvedBy: admin._id.toHexString(),
          resolutionReason: input.reason,
          requestHash,
          result: baseResult,
        },
        reason: input.reason,
        correlationId: ctx.correlationId,
        operationKey: auditOperationKey,
        occurredAt: now,
      },
      session,
    );

    output = {
      result: RecoveryRetryResultDtoSchema.parse({
        ...baseResult,
        auditLogId: auditRes.auditLog._id.toHexString(),
      }),
      replayed: false,
    };
  });

  if (!output) {
    throw new AuditRecoveryDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Failed to complete recovery retry transaction.',
    });
  }

  if (!output.replayed) {
    sharedOperationalMetrics.recordRecoveryRetry();
  }

  return output;
}

export type { RecoveryWorkRecord };
