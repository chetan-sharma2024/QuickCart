import crypto from 'node:crypto';
import { Types } from 'mongoose';
import {
  AdminDispatchOrderInputSchema,
  AdminDispatchQuerySchema,
  AdminResolveFailureInputSchema,
  AdminRevokeAssignmentInputSchema,
  CourierActiveOrderDtoSchema,
  CourierAvailabilityDtoSchema,
  CourierAvailabilityPatchInputSchema,
  CourierClaimInputSchema,
  CourierClaimResultDtoSchema,
  CourierDeclineResultDtoSchema,
  CourierFailDeliveryInputSchema,
  CourierOffersQuerySchema,
  CourierPickupInputSchema,
  CourierStartTripInputSchema,
  DeliveryOfferDtoSchema,
  IdempotencyKeySchema,
  ObjectIdSchema,
  OrderCommandResultDtoSchema,
  TrackingDtoSchema,
  computeDispatchCommandPayloadHash,
  serializeUtcDate,
  type AdminDispatchEntryDto,
  type AdminDispatchQuery,
  type AssignmentSummaryDto,
  type CorrelationId,
  type CourierActiveOrderDto,
  type CourierAvailabilityDto,
  type CourierClaimResultDto,
  type CourierDeclineResultDto,
  type DeliveryOfferDto,
  type OrderCommandResultDto,
  type PaginationMeta,
  type TrackingDto,
  type UserRole,
} from '@quickcart/contracts';
import {
  acquireCourierTripLockAtomic,
  appendAuditLog,
  appendInventoryMovement,
  appendOrderStatusHistory,
  assignOrderToCourierAtomic,
  attachOpenAssignmentToOrderAtomic,
  cancelOrderAfterFailureAtomic,
  claimOpenAssignmentAtomic,
  clearExpiredOfferReferenceFromOrderAtomic,
  createDeliveryAssignmentDocument,
  createDeliveryOtpDocument,
  deductUnreservedGroceryOnHandAtomic,
  enqueueEventOutbox,
  enqueueOperationJob,
  expireOpenAssignmentAtomic,
  failDeliveryAssignmentAtomic,
  findActiveAssignmentForOrderLean,
  findAuditLogByOperationKey,
  findDeclinedAssignmentIdsForCourier,
  findDeliveryAssignmentByIdLean,
  findDeliveryOtpByAssignmentIdLean,
  findGroceryItemByIdLean,
  findInventoryReservationByOrderId,
  findLatestPaymentAttemptForOrder,
  findOrderByIdLean,
  findOrdersMapByIds,
  findPaymentAttemptByIdLean,
  findPaymentAttemptsByOrderId,
  findPrimaryPaidAttemptForOrder,
  findUserByIdLean,
  findUsersByIdsMap,
  getNextAttemptNumberForOrder,
  getStoreSettingsLean,
  invalidateDeliveryOtpByAssignmentAtomic,
  isMongoDuplicateKeyError,
  isUserOnline,
  listAdminDispatchRows,
  listAssignmentsByOrderIdLean,
  listDueOpenAssignments,
  listOpenEligibleOffers,
  listOrderStatusHistoryForOrder,
  markAssignmentPickedUpAtomic,
  markAssignmentStartedAtomic,
  markOrderDeliveryFailedAtomic,
  markOrderOutForDeliveryAtomic,
  markOrderPickedUpAtomic,
  releaseCourierTripLockAtomic,
  resolveFailedAssignmentCustodyAtomic,
  returnGroceryItemOnHandAtomic,
  revertOrderAfterFailureRetryAtomic,
  revertOrderAssignmentToReadyAtomic,
  revokeActiveAssignmentAtomic,
  updateCourierAvailabilityAtomic,
  upsertAssignmentDeclineIdempotent,
  upsertFullRefundObligationAtomic,
  withTransaction,
  type DeliveryAssignmentRecord,
  type OrderRecord,
  type PersistenceSession,
  type RefundRecord,
  type UserRecord,
} from '@quickcart/persistence';
import { toOrderDetailDto } from '../checkout/dto.js';
import {
  createPersistentNotificationWithOutbox,
  notifyActiveAdminsWithOutbox,
} from '../notifications/service.js';
import { toOrderCommandResultDto } from '../orders/dto.js';
import {
  computeDispatchFilterDigest,
  decodeAdminDispatchCursor,
  decodeOfferCursor,
  encodeAdminDispatchCursor,
  encodeOfferCursor,
} from './cursor.js';
import {
  computeOrderItemCount,
  formatCoarseArea,
  toAdminDispatchEntryDto,
  toAssignmentDetailDto,
  toAssignmentSummaryDto,
  toDeliveryOfferDto,
} from './dto.js';
import { DispatchDomainError } from './errors.js';
import {
  assertOtpCryptoKeysConfigured,
  encryptAndProtectDeliveryOtp,
  generateSixDigitDeliveryOtp,
} from './otp-crypto.js';
import {
  evaluateAdminDispatchRule,
  evaluateAdminResolveFailureRule,
  evaluateAdminRevokeRule,
  evaluateCourierFailRule,
  evaluateCourierOperationalEligibility,
  evaluateCourierPickupRule,
  evaluateCourierStartTripRule,
  evaluateOfferClaimability,
} from './rules.js';
import {
  deriveTrackingConnectionState,
  evaluateOrderTrackingViewerAccess,
  reconcileFailureResolutionItems,
} from './tracking-rules.js';

export const DEFAULT_HEARTBEAT_CUTOFF_SECONDS = 90;
export const DEFAULT_DELIVERY_OTP_TTL_MINUTES = 30;
export const DEFAULT_DELIVERY_OTP_MAX_ATTEMPTS = 5;

export interface DispatchCommandContext {
  correlationId: CorrelationId;
  idempotencyKey?: string | null;
  now?: Date;
  heartbeatCutoffSeconds?: number;
  otpEncryptionKey?: string | undefined;
  otpEncryptionKeyId?: string | undefined;
  otpPreviousEncryptionKey?: string | undefined;
  otpPreviousEncryptionKeyId?: string | undefined;
  otpHmacKey?: string | undefined;
  otpHmacKeyId?: string | undefined;
  otpPreviousHmacKey?: string | undefined;
  otpPreviousHmacKeyId?: string | undefined;
  otpTtlMinutes?: number;
  otpMaxAttempts?: number;
  otpResendCooldownSeconds?: number;
  otpMaxTotalFailedAttempts?: number;
  otpMaxRegenerations?: number;
}

export interface DispatchCommandHooks {
  beforeTransactionCommit?: () => Promise<void>;
}

function shortDigest(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 24);
}

function assertValidIdempotencyKey(rawKey: string | null | undefined): string {
  const parsed = IdempotencyKeySchema.safeParse(rawKey);
  if (!parsed.success) {
    throw new DispatchDomainError({
      httpStatus: 400,
      code: 'IDEMPOTENCY_KEY_REQUIRED',
      message: 'A valid Idempotency-Key header (16 to 128 characters) is required.',
      details: [
        {
          field: 'Idempotency-Key',
          code: 'IDEMPOTENCY_KEY_REQUIRED',
          message: 'Provide a stable Idempotency-Key header for safe command retries.',
        },
      ],
    });
  }
  return parsed.data;
}

function throwValidationIssues(
  code: 'VALIDATION_ERROR' | 'FILTER_INVALID',
  message: string,
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): never {
  throw new DispatchDomainError({
    httpStatus: 400,
    code,
    message,
    details: issues.slice(0, 10).map((issue) => ({
      ...(issue.path.length > 0 ? { field: issue.path.map(String).join('.') } : {}),
      code,
      message: issue.message,
    })),
  });
}

function throwVersionConflict(
  entityName: 'Order' | 'DeliveryAssignment' | 'User',
  expectedVersion: number,
  actualVersion: number,
): never {
  throw new DispatchDomainError({
    httpStatus: 409,
    code: 'VERSION_CONFLICT',
    currentVersion: actualVersion,
    message: `${entityName} version mismatch (expected ${expectedVersion}, current is ${actualVersion}). Refresh before retrying.`,
    details: [
      {
        field: 'expectedVersion',
        code: 'VERSION_CONFLICT',
        message: `Expected version ${expectedVersion}, current version is ${actualVersion}.`,
      },
    ],
  });
}

async function assertActiveAdminForDispatch(
  adminId: string,
  session?: PersistenceSession,
): Promise<UserRecord> {
  const parsed = ObjectIdSchema.safeParse(adminId);
  if (!parsed.success) {
    throw new DispatchDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  const actor = await findUserByIdLean(parsed.data, session);
  if (!actor) {
    throw new DispatchDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This account is suspended.',
    });
  }
  if (actor.role !== 'admin' || actor.status !== 'Active') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active administrator access is required.',
    });
  }
  return actor;
}

async function assertActiveVerifiedCourier(
  courierId: string,
  session?: PersistenceSession,
): Promise<UserRecord> {
  const parsed = ObjectIdSchema.safeParse(courierId);
  if (!parsed.success) {
    throw new DispatchDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  const actor = await findUserByIdLean(parsed.data, session);
  if (!actor) {
    throw new DispatchDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This courier account is suspended.',
    });
  }
  if (actor.role !== 'delivery') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active courier access is required.',
    });
  }
  if (actor.status !== 'Active') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_NOT_ACTIVE',
      message: 'Courier account activation is required.',
    });
  }
  if (!actor.emailVerifiedAt || !actor.phoneVerifiedAt) {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'VERIFICATION_REQUIRED',
      message: 'Email and phone verification are required before courier operations.',
    });
  }
  return actor;
}

function buildDispatchCommandOperationKey(
  commandSlug: string,
  targetId: Types.ObjectId,
  actorId: Types.ObjectId,
  idempotencyKey: string,
): string {
  return `dispatch-cmd:${commandSlug}:${targetId.toHexString()}:${shortDigest(`${actorId.toHexString()}:${idempotencyKey}`)}`;
}

async function tryReplayAdminDispatchResult(
  operationKey: string,
  requestHash: string,
  session?: PersistenceSession,
): Promise<OrderCommandResultDto | null> {
  const existing = await findAuditLogByOperationKey(operationKey, session);
  if (!existing) {
    return null;
  }
  const after = existing.after ?? {};
  if (after['requestHash'] !== requestHash) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'This Idempotency-Key was already used with different request parameters.',
    });
  }
  const parsed = OrderCommandResultDtoSchema.safeParse(after['result']);
  if (!parsed.success) {
    throw new DispatchDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Stored dispatch command replay payload is invalid.',
    });
  }
  return parsed.data;
}

async function hydrateOrderDetailForAuthorizedCourier(
  order: OrderRecord,
  courierName: string,
  session?: PersistenceSession,
) {
  const [reservation, paymentAttempts, timeline] = await Promise.all([
    findInventoryReservationByOrderId(order._id, session),
    findPaymentAttemptsByOrderId(order._id, session),
    listOrderStatusHistoryForOrder(order._id, session),
  ]);

  const primaryPaymentId = order.primaryPaymentAttemptId;
  const primaryOrLatestAttempt =
    (primaryPaymentId
      ? paymentAttempts.find((attempt) => attempt._id.equals(primaryPaymentId))
      : undefined) ??
    paymentAttempts.find((attempt) => attempt._id.equals(order.paymentAttemptId)) ??
    paymentAttempts[0] ??
    (await findPaymentAttemptByIdLean(order.paymentAttemptId, session));

  if (!reservation || !primaryOrLatestAttempt || timeline.length === 0) {
    throw new DispatchDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Order operational records are incomplete.',
    });
  }

  return toOrderDetailDto(order, reservation, primaryOrLatestAttempt, timeline, {
    courierName,
    includeCheckoutUrl: false,
  });
}

// ---------------------------------------------------------------------------
// API-046 POST /api/admin/orders/:id/actions/dispatch
// ---------------------------------------------------------------------------

export async function dispatchAdminOrderService(
  adminId: string,
  rawOrderId: string,
  rawInput: unknown,
  ctx: DispatchCommandContext,
  hooks?: DispatchCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const admin = await assertActiveAdminForDispatch(adminId);

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const parsedInput = AdminDispatchOrderInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Dispatch request payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input = parsedInput.data;

  const initialOrder = await findOrderByIdLean(parsedOrderId.data);
  if (!initialOrder) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const requestHash = await computeDispatchCommandPayloadHash(
    'admin.dispatch',
    initialOrder._id.toHexString(),
    { expectedVersion: input.expectedVersion },
  );
  const operationKey = buildDispatchCommandOperationKey(
    'admin-dispatch',
    initialOrder._id,
    admin._id,
    idempotencyKey,
  );

  const preReplay = await tryReplayAdminDispatchResult(operationKey, requestHash);
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  const now = ctx.now ?? new Date();
  let output: { result: OrderCommandResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayAdminDispatchResult(operationKey, requestHash, session);
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const [txOrder, txActiveAssignment, storeSettings] = await Promise.all([
        findOrderByIdLean(initialOrder._id, session),
        findActiveAssignmentForOrderLean(initialOrder._id, session),
        getStoreSettingsLean(session),
      ]);

      if (!txOrder) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order not found.',
        });
      }

      if (!storeSettings) {
        throw new DispatchDomainError({
          httpStatus: 500,
          code: 'INTERNAL_ERROR',
          message: 'Store settings must be initialized before dispatching orders.',
        });
      }

      const dispatchRule = evaluateAdminDispatchRule(txOrder, txActiveAssignment);
      if (!dispatchRule.allowed) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: dispatchRule.code,
          currentVersion: txOrder.version,
          message: dispatchRule.message,
        });
      }

      if (txOrder.version !== input.expectedVersion) {
        throwVersionConflict('Order', input.expectedVersion, txOrder.version);
      }

      const attemptNumber = await getNextAttemptNumberForOrder(txOrder._id, session);
      const payoutMinor = storeSettings.courierPayoutMinor;
      const currency = storeSettings.currency;
      const expiresAt = new Date(now.getTime() + storeSettings.offerMinutes * 60_000);

      const createdAssignment = await createDeliveryAssignmentDocument(
        {
          orderId: txOrder._id,
          attemptNumber,
          dispatchedBy: admin._id,
          payoutMinor,
          currency,
          broadcastedAt: now,
          expiresAt,
        },
        session,
      );

      const updatedOrder = await attachOpenAssignmentToOrderAtomic({
        orderId: txOrder._id,
        assignmentId: createdAssignment._id,
        courierPayoutMinor: payoutMinor,
        expectedVersion: input.expectedVersion,
        session,
      });

      if (!updatedOrder) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Order state or version changed concurrently while opening dispatch.',
        });
      }

      const assignmentSummary = toAssignmentSummaryDto(createdAssignment, null);
      const commandResult = toOrderCommandResultDto({
        order: updatedOrder,
        assignment: assignmentSummary,
      });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: admin._id.toHexString(),
          action: 'order.dispatched',
          entityType: 'Order',
          entityId: updatedOrder._id.toHexString(),
          before: {
            orderStatus: txOrder.orderStatus,
            currentAssignmentId: txOrder.currentAssignmentId?.toHexString() ?? null,
            version: txOrder.version,
          },
          after: {
            requestHash,
            result: commandResult,
            assignmentId: createdAssignment._id.toHexString(),
            attemptNumber: createdAssignment.attemptNumber,
            payoutMinor,
            currency,
            expiresAt: expiresAt.toISOString(),
            orderVersion: updatedOrder.version,
          },
          reason: `Dispatched delivery offer attempt #${attemptNumber} by admin ${admin.name}`,
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `dispatch-offer:${createdAssignment._id.toHexString()}:v${createdAssignment.version}`,
          eventType: 'dispatch.new_delivery_request',
          aggregateType: 'DeliveryAssignment',
          aggregateId: createdAssignment._id.toHexString(),
          aggregateVersion: createdAssignment.version,
          audience: {
            kind: 'role',
            role: 'delivery',
          },
          payload: {
            id: createdAssignment._id.toHexString(),
            orderId: updatedOrder._id.toHexString(),
            orderNumber: updatedOrder.orderNumber,
            attemptNumber: createdAssignment.attemptNumber,
            coarseArea: formatCoarseArea(updatedOrder),
            itemCount: computeOrderItemCount(updatedOrder),
            payoutMinor: createdAssignment.payoutMinor,
            currency: createdAssignment.currency,
            expiresAt: expiresAt.toISOString(),
            version: createdAssignment.version,
          },
        },
        session,
      );

      await hooks?.beforeTransactionCommit?.();
      output = { result: commandResult, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayAdminDispatchResult(operationKey, requestHash);
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
      throw new DispatchDomainError({
        httpStatus: 409,
        code: 'ACTIVE_ASSIGNMENT_EXISTS',
        message: 'An active delivery assignment already exists for this order.',
      });
    }
    throw error;
  }

  if (!output) {
    throw new Error('Order dispatch completed without output.');
  }
  return output;
}

// ---------------------------------------------------------------------------
// API-047 POST /api/admin/orders/:id/actions/revoke
// ---------------------------------------------------------------------------

export async function revokeAdminAssignmentService(
  adminId: string,
  rawOrderId: string,
  rawInput: unknown,
  ctx: DispatchCommandContext,
  hooks?: DispatchCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const admin = await assertActiveAdminForDispatch(adminId);

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const parsedInput = AdminRevokeAssignmentInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Revoke assignment payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input = parsedInput.data;

  const initialOrder = await findOrderByIdLean(parsedOrderId.data);
  if (!initialOrder) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const requestHash = await computeDispatchCommandPayloadHash(
    'admin.revoke',
    initialOrder._id.toHexString(),
    {
      assignmentId: input.assignmentId,
      reason: input.reason,
      expectedVersion: input.expectedVersion,
    },
  );
  const operationKey = buildDispatchCommandOperationKey(
    'admin-revoke',
    initialOrder._id,
    admin._id,
    idempotencyKey,
  );

  const preReplay = await tryReplayAdminDispatchResult(operationKey, requestHash);
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  const now = ctx.now ?? new Date();
  let output: { result: OrderCommandResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayAdminDispatchResult(operationKey, requestHash, session);
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const [txOrder, txAssignment] = await Promise.all([
        findOrderByIdLean(initialOrder._id, session),
        findDeliveryAssignmentByIdLean(input.assignmentId, session),
      ]);

      if (!txOrder) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order not found.',
        });
      }

      if (!txAssignment || !txAssignment.orderId.equals(txOrder._id)) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'ASSIGNMENT_NOT_FOUND',
          message: 'Delivery assignment was not found for this order.',
        });
      }

      const revokeRule = evaluateAdminRevokeRule(txOrder, txAssignment);
      if (!revokeRule.allowed) {
        throw new DispatchDomainError({
          httpStatus: revokeRule.code === 'ASSIGNMENT_NOT_FOUND' ? 404 : 409,
          code: revokeRule.code,
          currentVersion: txAssignment.version,
          message: revokeRule.message,
        });
      }

      if (txAssignment.version !== input.expectedVersion) {
        throwVersionConflict('DeliveryAssignment', input.expectedVersion, txAssignment.version);
      }

      const revokedAssignment = await revokeActiveAssignmentAtomic({
        assignmentId: txAssignment._id,
        orderId: txOrder._id,
        expectedVersion: input.expectedVersion,
        reason: input.reason,
        cancelledBy: admin._id,
        now,
        session,
      });

      if (!revokedAssignment) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Assignment state changed concurrently while revoking.',
        });
      }

      const formerCourierId = txAssignment.assignedTo;
      if (formerCourierId) {
        const releasedLock = await releaseCourierTripLockAtomic({
          courierId: formerCourierId,
          orderId: txOrder._id,
          assignmentId: txAssignment._id,
          session,
        });
        if (!releasedLock) {
          throw new DispatchDomainError({
            httpStatus: 409,
            code: 'VERSION_CONFLICT',
            message: 'Courier trip lock did not match the assignment being revoked.',
          });
        }
      }

      const updatedOrder = await revertOrderAssignmentToReadyAtomic({
        orderId: txOrder._id,
        assignmentId: txAssignment._id,
        session,
      });
      if (!updatedOrder) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Order assignment pointer changed concurrently while revoking.',
        });
      }

      const trimmedReason = input.reason.trim();
      if (txOrder.orderStatus === 'Assigned') {
        await appendOrderStatusHistory(
          {
            orderId: updatedOrder._id,
            fromStatus: 'Assigned',
            toStatus: 'ReadyForPickup',
            actorType: 'User',
            actorId: admin._id,
            reason: trimmedReason,
            assignmentId: txAssignment._id,
            orderVersion: updatedOrder.version,
            operationKey: `order-hist:revoke:${txAssignment._id.toHexString()}:v${updatedOrder.version}`,
            occurredAt: now,
          },
          session,
        );
      }

      const formerCourier = formerCourierId
        ? await findUserByIdLean(formerCourierId, session)
        : null;
      const assignmentSummary = toAssignmentSummaryDto(
        revokedAssignment,
        formerCourier?.name ?? null,
      );
      const commandResult = toOrderCommandResultDto({
        order: updatedOrder,
        assignment: assignmentSummary,
      });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: admin._id.toHexString(),
          action: 'assignment.revoked',
          entityType: 'DeliveryAssignment',
          entityId: revokedAssignment._id.toHexString(),
          before: {
            assignmentStatus: txAssignment.status,
            assignedTo: formerCourierId?.toHexString() ?? null,
            assignmentVersion: txAssignment.version,
            orderStatus: txOrder.orderStatus,
            orderVersion: txOrder.version,
          },
          after: {
            requestHash,
            result: commandResult,
            assignmentStatus: revokedAssignment.status,
            assignmentVersion: revokedAssignment.version,
            orderStatus: updatedOrder.orderStatus,
            orderVersion: updatedOrder.version,
          },
          reason: trimmedReason,
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `dispatch-revoked:${revokedAssignment._id.toHexString()}:v${revokedAssignment.version}`,
          eventType: 'dispatch.assignment_revoked',
          aggregateType: 'DeliveryAssignment',
          aggregateId: revokedAssignment._id.toHexString(),
          aggregateVersion: revokedAssignment.version,
          audience: formerCourierId
            ? {
                kind: 'assignment',
                assignmentId: revokedAssignment._id.toHexString(),
                userIds: [formerCourierId.toHexString()],
              }
            : {
                kind: 'role',
                role: 'delivery',
              },
          payload: {
            assignmentId: revokedAssignment._id.toHexString(),
            orderId: updatedOrder._id.toHexString(),
            reason: trimmedReason,
            revokedAt: now.toISOString(),
            formerCourierId: formerCourierId?.toHexString() ?? null,
          },
        },
        session,
      );

      if (txOrder.orderStatus === 'Assigned') {
        await enqueueEventOutbox(
          {
            eventId: `order-revoked-ready:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
            eventType: 'orders.ready_for_pickup',
            aggregateType: 'Order',
            aggregateId: updatedOrder._id.toHexString(),
            aggregateVersion: updatedOrder.version,
            audience: {
              kind: 'user',
              userIds: [updatedOrder.customerId.toHexString()],
            },
            payload: {
              orderId: updatedOrder._id.toHexString(),
              orderNumber: updatedOrder.orderNumber,
              orderStatus: updatedOrder.orderStatus,
              paymentStatus: updatedOrder.paymentStatus,
              version: updatedOrder.version,
            },
          },
          session,
        );

        await createPersistentNotificationWithOutbox(
          {
            userId: updatedOrder.customerId,
            type: 'orders.ready_for_pickup',
            title: `Order ${updatedOrder.orderNumber} awaiting courier`,
            body: `Your order ${updatedOrder.orderNumber} is awaiting a new courier assignment.`,
            resourceType: 'Order',
            resourceId: updatedOrder._id,
            eventId: `order-revoked-ready:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          },
          session,
        );
      }

      if (formerCourierId) {
        await createPersistentNotificationWithOutbox(
          {
            userId: formerCourierId,
            type: 'dispatch.assignment_revoked',
            title: `Assignment revoked for ${updatedOrder.orderNumber}`,
            body: `Your delivery assignment for order ${updatedOrder.orderNumber} was revoked before pickup.`,
            resourceType: 'Order',
            resourceId: updatedOrder._id,
            eventId: `dispatch-revoked:${revokedAssignment._id.toHexString()}:v${revokedAssignment.version}`,
          },
          session,
        );
      }

      await hooks?.beforeTransactionCommit?.();
      output = { result: commandResult, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayAdminDispatchResult(operationKey, requestHash);
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
    }
    throw error;
  }

  if (!output) {
    throw new Error('Assignment revocation completed without output.');
  }
  return output;
}

// ---------------------------------------------------------------------------
// Stage 09 Pre-Pickup Cancellation Hook & API-042 Assignment Hydration Helper
// ---------------------------------------------------------------------------

export async function cancelActiveDispatchForOrderInTx(input: {
  order: OrderRecord;
  actorId: Types.ObjectId;
  actorRole: 'admin' | 'customer';
  reason: string;
  now: Date;
  session: PersistenceSession;
}): Promise<AssignmentSummaryDto | undefined> {
  if (!input.order.currentAssignmentId) {
    return undefined;
  }

  const txAssignment = await findDeliveryAssignmentByIdLean(
    input.order.currentAssignmentId,
    input.session,
  );
  if (!txAssignment || !txAssignment.isActive) {
    return undefined;
  }

  if (txAssignment.custodyStatus === 'Held') {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'CUSTODY_HELD',
      message: 'Cannot cancel assignment while courier custody is held.',
    });
  }

  const revokedAssignment = await revokeActiveAssignmentAtomic({
    assignmentId: txAssignment._id,
    orderId: input.order._id,
    reason: input.reason,
    cancelledBy: input.actorId,
    now: input.now,
    session: input.session,
  });
  if (!revokedAssignment) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'VERSION_CONFLICT',
      message: 'Active delivery assignment changed concurrently during order cancellation.',
    });
  }

  const formerCourierId = txAssignment.assignedTo;
  if (formerCourierId) {
    await releaseCourierTripLockAtomic({
      courierId: formerCourierId,
      orderId: input.order._id,
      assignmentId: txAssignment._id,
      session: input.session,
    });
  }

  await enqueueEventOutbox(
    {
      eventId: `dispatch-revoked-cancel:${revokedAssignment._id.toHexString()}:v${revokedAssignment.version}`,
      eventType: 'dispatch.assignment_revoked',
      aggregateType: 'DeliveryAssignment',
      aggregateId: revokedAssignment._id.toHexString(),
      aggregateVersion: revokedAssignment.version,
      audience: formerCourierId
        ? {
            kind: 'assignment',
            assignmentId: revokedAssignment._id.toHexString(),
            userIds: [formerCourierId.toHexString()],
          }
        : {
            kind: 'role',
            role: 'delivery',
          },
      payload: {
        assignmentId: revokedAssignment._id.toHexString(),
        orderId: input.order._id.toHexString(),
        reason: input.reason.trim(),
        revokedAt: input.now.toISOString(),
        formerCourierId: formerCourierId?.toHexString() ?? null,
      },
    },
    input.session,
  );

  if (formerCourierId) {
    await createPersistentNotificationWithOutbox(
      {
        userId: formerCourierId,
        type: 'dispatch.assignment_revoked',
        title: `Assignment cancelled for ${input.order.orderNumber}`,
        body: `Your assignment for order ${input.order.orderNumber} was cancelled because the order was cancelled.`,
        resourceType: 'Order',
        resourceId: input.order._id,
        eventId: `dispatch-revoked-cancel:${revokedAssignment._id.toHexString()}:v${revokedAssignment.version}`,
      },
      input.session,
    );
  }

  const formerCourier = formerCourierId
    ? await findUserByIdLean(formerCourierId, input.session)
    : null;
  return toAssignmentSummaryDto(revokedAssignment, formerCourier?.name ?? null);
}

export async function listOrderAssignmentsSummaryForOrderDetail(
  orderId: Types.ObjectId,
): Promise<AssignmentSummaryDto[]> {
  const assignments = await listAssignmentsByOrderIdLean(orderId);
  if (assignments.length === 0) {
    return [];
  }
  const courierIds = assignments
    .map((item) => item.assignedTo)
    .filter((id): id is Types.ObjectId => Boolean(id));
  const usersById = await findUsersByIdsMap(courierIds);
  return assignments.map((item) =>
    toAssignmentSummaryDto(
      item,
      item.assignedTo ? (usersById.get(item.assignedTo.toHexString())?.name ?? null) : null,
    ),
  );
}

// ---------------------------------------------------------------------------
// API-050 GET /api/admin/dispatch
// ---------------------------------------------------------------------------

export async function listAdminDispatchService(
  adminId: string,
  rawQuery: Record<string, unknown>,
): Promise<{ items: AdminDispatchEntryDto[]; meta: PaginationMeta }> {
  await assertActiveAdminForDispatch(adminId);

  const parsed = AdminDispatchQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throwValidationIssues(
      'FILTER_INVALID',
      'Dispatch queue filter query parameters are invalid.',
      parsed.error.issues,
    );
  }
  const query: AdminDispatchQuery = parsed.data;

  const filterDigest = computeDispatchFilterDigest({
    queue: query.queue ?? '',
    status: query.status ?? '',
    courierId: query.courierId ?? '',
    orderId: query.orderId ?? '',
    custodyStatus: query.custodyStatus ?? '',
    limit: query.limit,
  });

  let cursorPos: ReturnType<typeof decodeAdminDispatchCursor> | undefined;
  if (query.cursor) {
    try {
      cursorPos = decodeAdminDispatchCursor(query.cursor, filterDigest);
    } catch {
      throw new DispatchDomainError({
        httpStatus: 400,
        code: 'FILTER_INVALID',
        message: 'Pagination cursor is invalid or does not match active dispatch filters.',
        details: [
          {
            field: 'cursor',
            code: 'CURSOR_INVALID',
            message: 'Reload the first page of dispatch entries.',
          },
        ],
      });
    }
  }

  const rows = await listAdminDispatchRows({
    ...(query.queue ? { queue: query.queue } : {}),
    ...(query.status ? { status: query.status } : {}),
    ...(query.courierId ? { courierId: new Types.ObjectId(query.courierId) } : {}),
    ...(query.orderId ? { orderId: new Types.ObjectId(query.orderId) } : {}),
    ...(query.custodyStatus ? { custodyStatus: query.custodyStatus } : {}),
    limit: query.limit,
    ...(cursorPos ? { cursor: cursorPos } : {}),
  });

  const userIds: Types.ObjectId[] = [];
  for (const row of rows.items) {
    userIds.push(row.order.customerId);
    if (row.assignment?.assignedTo) {
      userIds.push(row.assignment.assignedTo);
    } else if (row.order.deliveryPartnerId) {
      userIds.push(row.order.deliveryPartnerId);
    }
  }
  const usersById = await findUsersByIdsMap(userIds);

  const items = rows.items.map((row) => {
    const customer = usersById.get(row.order.customerId.toHexString());
    const courierObjId = row.assignment?.assignedTo ?? row.order.deliveryPartnerId ?? null;
    const courier = courierObjId ? usersById.get(courierObjId.toHexString()) : undefined;
    return toAdminDispatchEntryDto({
      order: row.order,
      assignment: row.assignment,
      customerEmail: customer?.email ?? null,
      courierName: courier?.name ?? null,
    });
  });

  const last = rows.items[rows.items.length - 1];
  const nextCursor =
    rows.hasMore && last
      ? encodeAdminDispatchCursor({ createdAt: last.sortCreatedAt, id: last.sortId }, filterDigest)
      : null;

  return {
    items,
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

// ---------------------------------------------------------------------------
// API-051 PATCH /api/delivery/availability
// ---------------------------------------------------------------------------

export async function updateCourierAvailabilityService(
  courierId: string,
  rawInput: unknown,
  ctx: { now?: Date; heartbeatCutoffSeconds?: number } = {},
): Promise<CourierAvailabilityDto> {
  const courier = await assertActiveVerifiedCourier(courierId);
  const parsed = CourierAvailabilityPatchInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Courier availability update payload is invalid.',
      parsed.error.issues,
    );
  }
  const input = parsed.data;
  const now = ctx.now ?? new Date();
  const cutoffSeconds = ctx.heartbeatCutoffSeconds ?? DEFAULT_HEARTBEAT_CUTOFF_SECONDS;

  if (
    input.isAvailable &&
    (courier.activeOrderId !== null || courier.activeAssignmentId !== null)
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'ACTIVE_TRIP',
      currentVersion: courier.version,
      message: 'Cannot mark available while an active trip assignment lock is open.',
    });
  }

  if (courier.version !== input.expectedVersion) {
    throwVersionConflict('User', input.expectedVersion, courier.version);
  }

  const updated = await updateCourierAvailabilityAtomic({
    courierId: courier._id,
    isAvailable: input.isAvailable,
    expectedVersion: input.expectedVersion,
  });

  if (!updated) {
    const latest = await findUserByIdLean(courier._id);
    if (latest && input.isAvailable && (latest.activeOrderId || latest.activeAssignmentId)) {
      throw new DispatchDomainError({
        httpStatus: 409,
        code: 'ACTIVE_TRIP',
        currentVersion: latest.version,
        message: 'Cannot mark available while an active trip assignment lock is open.',
      });
    }
    throwVersionConflict('User', input.expectedVersion, latest?.version ?? courier.version);
  }

  const eligibility = evaluateCourierOperationalEligibility({
    courier: updated,
    now,
    heartbeatCutoffSeconds: cutoffSeconds,
  });

  return CourierAvailabilityDtoSchema.parse({
    isAvailable: updated.isAvailable,
    isOnline: isUserOnline(updated.lastSeenAt, updated.status, now, cutoffSeconds),
    eligibleToClaim: eligibility.eligible,
    activeOrderId: updated.activeOrderId ? updated.activeOrderId.toHexString() : null,
    activeAssignmentId: updated.activeAssignmentId
      ? updated.activeAssignmentId.toHexString()
      : null,
    lastSeenAt: updated.lastSeenAt ? updated.lastSeenAt.toISOString() : null,
    version: updated.version,
  });
}

export async function getCourierAvailabilityService(
  courierId: string,
  ctx: { now?: Date; heartbeatCutoffSeconds?: number } = {},
): Promise<CourierAvailabilityDto> {
  const courier = await assertActiveVerifiedCourier(courierId);
  const now = ctx.now ?? new Date();
  const cutoffSeconds = ctx.heartbeatCutoffSeconds ?? DEFAULT_HEARTBEAT_CUTOFF_SECONDS;
  const eligibility = evaluateCourierOperationalEligibility({
    courier,
    now,
    heartbeatCutoffSeconds: cutoffSeconds,
  });

  return CourierAvailabilityDtoSchema.parse({
    isAvailable: courier.isAvailable,
    isOnline: isUserOnline(courier.lastSeenAt, courier.status, now, cutoffSeconds),
    eligibleToClaim: eligibility.eligible,
    activeOrderId: courier.activeOrderId ? courier.activeOrderId.toHexString() : null,
    activeAssignmentId: courier.activeAssignmentId
      ? courier.activeAssignmentId.toHexString()
      : null,
    lastSeenAt: courier.lastSeenAt ? courier.lastSeenAt.toISOString() : null,
    version: courier.version,
  });
}

// ---------------------------------------------------------------------------
// API-052 GET /api/delivery/assignments (non-PII open offers)
// ---------------------------------------------------------------------------

export async function listCourierOffersService(
  courierId: string,
  rawQuery: Record<string, unknown>,
  ctx: { now?: Date; heartbeatCutoffSeconds?: number } = {},
): Promise<{ items: DeliveryOfferDto[]; meta: PaginationMeta }> {
  const courier = await assertActiveVerifiedCourier(courierId);
  const parsed = CourierOffersQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    throwValidationIssues(
      'FILTER_INVALID',
      'Courier offer query parameters are invalid.',
      parsed.error.issues,
    );
  }
  const query = parsed.data;
  const now = ctx.now ?? new Date();
  const cutoffSeconds = ctx.heartbeatCutoffSeconds ?? DEFAULT_HEARTBEAT_CUTOFF_SECONDS;

  let cursorPos: ReturnType<typeof decodeOfferCursor> | undefined;
  if (query.cursor) {
    try {
      cursorPos = decodeOfferCursor(query.cursor);
    } catch {
      throw new DispatchDomainError({
        httpStatus: 400,
        code: 'FILTER_INVALID',
        message: 'Offer pagination cursor is invalid.',
        details: [
          {
            field: 'cursor',
            code: 'CURSOR_INVALID',
            message: 'Reload the first page of available delivery offers.',
          },
        ],
      });
    }
  }

  const eligibility = evaluateCourierOperationalEligibility({
    courier,
    now,
    heartbeatCutoffSeconds: cutoffSeconds,
  });

  if (!eligibility.eligible) {
    return {
      items: [],
      meta: {
        nextCursor: null,
        limit: query.limit,
      },
    };
  }

  const declinedIds = await findDeclinedAssignmentIdsForCourier(courier._id);
  const offersResult = await listOpenEligibleOffers({
    excludedAssignmentIds: declinedIds,
    now,
    limit: query.limit,
    ...(cursorPos ? { cursor: cursorPos } : {}),
  });

  if (offersResult.items.length === 0) {
    return {
      items: [],
      meta: {
        nextCursor: null,
        limit: query.limit,
      },
    };
  }

  const orderMap = await findOrdersMapByIds(offersResult.items.map((a) => a.orderId));
  const items: DeliveryOfferDto[] = [];
  for (const assignment of offersResult.items) {
    const order = orderMap.get(assignment.orderId.toHexString());
    if (
      !order ||
      order.orderStatus !== 'ReadyForPickup' ||
      !order.currentAssignmentId?.equals(assignment._id)
    ) {
      continue;
    }
    items.push(DeliveryOfferDtoSchema.parse(toDeliveryOfferDto(assignment, order)));
  }

  const last = offersResult.items[offersResult.items.length - 1];
  const nextCursor =
    offersResult.hasMore && last
      ? encodeOfferCursor({ expiresAt: last.expiresAt, id: last._id })
      : null;

  return {
    items,
    meta: {
      nextCursor,
      limit: query.limit,
    },
  };
}

// ---------------------------------------------------------------------------
// API-055 POST /api/delivery/assignments/:id/decline
// ---------------------------------------------------------------------------

export async function declineCourierAssignmentService(
  courierId: string,
  rawAssignmentId: string,
  ctx: { now?: Date } = {},
): Promise<CourierDeclineResultDto> {
  const courier = await assertActiveVerifiedCourier(courierId);
  const parsedId = ObjectIdSchema.safeParse(rawAssignmentId);
  if (!parsedId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery offer was not found.',
    });
  }

  const assignment = await findDeliveryAssignmentByIdLean(parsedId.data);
  if (!assignment) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery offer was not found.',
    });
  }

  const now = ctx.now ?? new Date();
  if (assignment.status === 'Assigned') {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'ASSIGNMENT_TAKEN',
      message: 'This delivery offer has already been claimed.',
    });
  }
  if (
    assignment.status === 'Expired' ||
    (assignment.status === 'Open' && assignment.expiresAt <= now)
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'OFFER_EXPIRED',
      message: 'This delivery offer has expired.',
    });
  }
  if (!assignment.isActive || assignment.status !== 'Open') {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'OFFER_CLOSED',
      message: 'This delivery offer is no longer open.',
    });
  }

  await upsertAssignmentDeclineIdempotent({
    assignmentId: assignment._id,
    courierId: courier._id,
    declinedAt: now,
  });

  return CourierDeclineResultDtoSchema.parse({
    declined: true,
    assignmentId: assignment._id.toHexString(),
  });
}

// ---------------------------------------------------------------------------
// API-054 POST /api/delivery/assignments/:id/claim
// ---------------------------------------------------------------------------

async function tryReplayCourierClaim(params: {
  operationKey: string;
  requestHash: string;
  courier: UserRecord;
  assignmentId: Types.ObjectId;
  session?: PersistenceSession;
}): Promise<CourierClaimResultDto | null> {
  const existing = await findAuditLogByOperationKey(params.operationKey, params.session);
  if (!existing) {
    return null;
  }
  const after = existing.after ?? {};
  if (after['requestHash'] !== params.requestHash) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'This Idempotency-Key was already used with different claim parameters.',
    });
  }

  const [liveCourier, liveAssignment] = await Promise.all([
    findUserByIdLean(params.courier._id, params.session),
    findDeliveryAssignmentByIdLean(params.assignmentId, params.session),
  ]);

  if (!liveCourier || liveCourier.status === 'Suspended') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This courier account is suspended.',
    });
  }
  if (
    !liveAssignment ||
    !liveAssignment.isActive ||
    liveAssignment.status !== 'Assigned' ||
    !liveAssignment.assignedTo?.equals(liveCourier._id) ||
    !liveCourier.activeAssignmentId?.equals(liveAssignment._id) ||
    !liveCourier.activeOrderId?.equals(liveAssignment.orderId)
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This assignment is no longer active for your courier account.',
    });
  }

  const liveOrder = await findOrderByIdLean(liveAssignment.orderId, params.session);
  if (
    !liveOrder ||
    liveOrder.orderStatus !== 'Assigned' ||
    !liveOrder.currentAssignmentId?.equals(liveAssignment._id) ||
    !liveOrder.deliveryPartnerId?.equals(liveCourier._id)
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This assignment is no longer active for your courier account.',
    });
  }

  const orderDetail = await hydrateOrderDetailForAuthorizedCourier(
    liveOrder,
    liveCourier.name,
    params.session,
  );
  return CourierClaimResultDtoSchema.parse({
    order: orderDetail,
    assignment: toAssignmentDetailDto(liveAssignment, liveCourier.name),
  });
}

export async function claimCourierAssignmentService(
  courierId: string,
  rawAssignmentId: string,
  rawInput: unknown,
  ctx: DispatchCommandContext,
  hooks?: DispatchCommandHooks,
): Promise<{ result: CourierClaimResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const courier = await assertActiveVerifiedCourier(courierId);

  const parsedAssignmentId = ObjectIdSchema.safeParse(rawAssignmentId);
  if (!parsedAssignmentId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found.',
    });
  }

  const parsedInput = CourierClaimInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Claim request payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input = parsedInput.data;

  const assignmentObjId = new Types.ObjectId(parsedAssignmentId.data);
  const requestHash = await computeDispatchCommandPayloadHash(
    'courier.claim',
    assignmentObjId.toHexString(),
    { expectedVersion: input.expectedVersion },
  );
  const operationKey = buildDispatchCommandOperationKey(
    'courier-claim',
    assignmentObjId,
    courier._id,
    idempotencyKey,
  );

  const preReplay = await tryReplayCourierClaim({
    operationKey,
    requestHash,
    courier,
    assignmentId: assignmentObjId,
  });
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  const now = ctx.now ?? new Date();
  const cutoffSeconds = ctx.heartbeatCutoffSeconds ?? DEFAULT_HEARTBEAT_CUTOFF_SECONDS;
  const onlineCutoff = new Date(now.getTime() - cutoffSeconds * 1000);
  let output: { result: CourierClaimResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayCourierClaim({
        operationKey,
        requestHash,
        courier,
        assignmentId: assignmentObjId,
        session,
      });
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const [txCourier, txAssignment] = await Promise.all([
        findUserByIdLean(courier._id, session),
        findDeliveryAssignmentByIdLean(assignmentObjId, session),
      ]);

      if (!txCourier) {
        throw new DispatchDomainError({
          httpStatus: 401,
          code: 'UNAUTHENTICATED',
          message: 'Courier authentication is required.',
        });
      }
      if (txCourier.status === 'Suspended') {
        throw new DispatchDomainError({
          httpStatus: 403,
          code: 'ACCOUNT_SUSPENDED',
          message: 'This courier account is suspended.',
        });
      }
      if (!txAssignment) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'ASSIGNMENT_NOT_FOUND',
          message: 'Delivery offer was not found.',
        });
      }

      const txOrder = await findOrderByIdLean(txAssignment.orderId, session);
      if (!txOrder) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'ASSIGNMENT_NOT_FOUND',
          message: 'Order for this delivery offer was not found.',
        });
      }

      const eligibility = evaluateCourierOperationalEligibility({
        courier: txCourier,
        now,
        heartbeatCutoffSeconds: cutoffSeconds,
      });
      if (!eligibility.eligible) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: eligibility.code,
          message: eligibility.message,
        });
      }

      const offerEvaluation = evaluateOfferClaimability({
        assignment: txAssignment,
        order: txOrder,
        now,
      });
      if (!offerEvaluation.allowed) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: offerEvaluation.code,
          currentVersion: txAssignment.version,
          message: offerEvaluation.message,
        });
      }

      if (txAssignment.version !== input.expectedVersion) {
        throwVersionConflict('DeliveryAssignment', input.expectedVersion, txAssignment.version);
      }

      const updatedAssignment = await claimOpenAssignmentAtomic({
        assignmentId: txAssignment._id,
        orderId: txOrder._id,
        courierId: txCourier._id,
        expectedVersion: input.expectedVersion,
        now,
        session,
      });
      if (!updatedAssignment) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'ASSIGNMENT_TAKEN',
          message: 'This delivery offer is no longer open for claiming.',
        });
      }

      const updatedCourier = await acquireCourierTripLockAtomic({
        courierId: txCourier._id,
        orderId: txOrder._id,
        assignmentId: updatedAssignment._id,
        onlineCutoff,
        session,
      });
      if (!updatedCourier) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'COURIER_BUSY',
          message: 'Courier trip lock could not be acquired because courier eligibility changed.',
        });
      }

      const updatedOrder = await assignOrderToCourierAtomic({
        orderId: txOrder._id,
        assignmentId: updatedAssignment._id,
        courierId: txCourier._id,
        expectedVersion: txOrder.version,
        now,
        session,
      });
      if (!updatedOrder) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'ASSIGNMENT_TAKEN',
          message: 'Order dispatch state changed concurrently during assignment claim.',
        });
      }

      await appendOrderStatusHistory(
        {
          orderId: updatedOrder._id,
          fromStatus: 'ReadyForPickup',
          toStatus: 'Assigned',
          actorType: 'User',
          actorId: updatedCourier._id,
          reason: `Claimed by courier ${updatedCourier.name}`,
          assignmentId: updatedAssignment._id,
          orderVersion: updatedOrder.version,
          operationKey: `order-hist:claim:${updatedAssignment._id.toHexString()}:v${updatedOrder.version}`,
          occurredAt: now,
        },
        session,
      );

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: updatedCourier._id.toHexString(),
          action: 'assignment.claimed',
          entityType: 'DeliveryAssignment',
          entityId: updatedAssignment._id.toHexString(),
          before: {
            assignmentStatus: txAssignment.status,
            assignmentVersion: txAssignment.version,
            orderStatus: txOrder.orderStatus,
            orderVersion: txOrder.version,
          },
          after: {
            requestHash,
            assignmentId: updatedAssignment._id.toHexString(),
            orderId: updatedOrder._id.toHexString(),
            assignmentStatus: updatedAssignment.status,
            assignmentVersion: updatedAssignment.version,
            orderStatus: updatedOrder.orderStatus,
            orderVersion: updatedOrder.version,
          },
          reason: `Offer claimed by courier ${updatedCourier.name}`,
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `order-assigned:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          eventType: 'orders.assigned',
          aggregateType: 'Order',
          aggregateId: updatedOrder._id.toHexString(),
          aggregateVersion: updatedOrder.version,
          audience: {
            kind: 'assignment',
            assignmentId: updatedAssignment._id.toHexString(),
            userIds: [updatedOrder.customerId.toHexString(), updatedCourier._id.toHexString()],
          },
          payload: {
            orderId: updatedOrder._id.toHexString(),
            orderNumber: updatedOrder.orderNumber,
            orderStatus: updatedOrder.orderStatus,
            assignmentId: updatedAssignment._id.toHexString(),
            version: updatedOrder.version,
          },
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `dispatch-taken:${updatedAssignment._id.toHexString()}:v${updatedAssignment.version}`,
          eventType: 'dispatch.assignment_taken',
          aggregateType: 'DeliveryAssignment',
          aggregateId: updatedAssignment._id.toHexString(),
          aggregateVersion: updatedAssignment.version,
          audience: {
            kind: 'role',
            role: 'delivery',
          },
          payload: {
            assignmentId: updatedAssignment._id.toHexString(),
            orderId: updatedOrder._id.toHexString(),
            version: updatedAssignment.version,
            takenAt: now.toISOString(),
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: updatedOrder.customerId,
          type: 'orders.assigned',
          title: `Courier assigned to ${updatedOrder.orderNumber}`,
          body: `A courier has claimed delivery for your order ${updatedOrder.orderNumber}.`,
          resourceType: 'Order',
          resourceId: updatedOrder._id,
          eventId: `order-assigned:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
        },
        session,
      );

      await hooks?.beforeTransactionCommit?.();

      const orderDetail = await hydrateOrderDetailForAuthorizedCourier(
        updatedOrder,
        updatedCourier.name,
        session,
      );
      output = {
        result: CourierClaimResultDtoSchema.parse({
          order: orderDetail,
          assignment: toAssignmentDetailDto(updatedAssignment, updatedCourier.name),
        }),
        replayed: false,
      };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayCourierClaim({
        operationKey,
        requestHash,
        courier,
        assignmentId: assignmentObjId,
      });
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
      throw new DispatchDomainError({
        httpStatus: 409,
        code: 'ASSIGNMENT_TAKEN',
        message: 'This delivery offer was claimed concurrently.',
      });
    }
    throw error;
  }

  if (!output) {
    throw new Error('Assignment claim completed without output.');
  }
  return output;
}

// ---------------------------------------------------------------------------
// API-053 GET /api/delivery/active-order
// ---------------------------------------------------------------------------

export async function getCourierActiveOrderService(
  courierId: string,
): Promise<CourierActiveOrderDto> {
  const courier = await assertActiveVerifiedCourier(courierId);
  if (!courier.activeOrderId || !courier.activeAssignmentId) {
    return CourierActiveOrderDtoSchema.parse({
      order: null,
      assignment: null,
      custodyResolutionPending: false,
    });
  }

  const [order, assignment] = await Promise.all([
    findOrderByIdLean(courier.activeOrderId),
    findDeliveryAssignmentByIdLean(courier.activeAssignmentId),
  ]);

  if (
    !order ||
    !assignment ||
    !assignment.assignedTo?.equals(courier._id) ||
    !assignment.orderId.equals(order._id) ||
    !order.currentAssignmentId?.equals(assignment._id)
  ) {
    return CourierActiveOrderDtoSchema.parse({
      order: null,
      assignment: null,
      custodyResolutionPending: false,
    });
  }

  if (order.orderStatus === 'DeliveryFailed' || assignment.status === 'Failed') {
    return CourierActiveOrderDtoSchema.parse({
      order: null,
      assignment: toAssignmentDetailDto(assignment, courier.name),
      custodyResolutionPending: true,
    });
  }

  const orderDetail = await hydrateOrderDetailForAuthorizedCourier(order, courier.name);
  return CourierActiveOrderDtoSchema.parse({
    order: orderDetail,
    assignment: toAssignmentDetailDto(assignment, courier.name),
    custodyResolutionPending: false,
  });
}

// ---------------------------------------------------------------------------
// Background Offer Expiry Worker Helper (Stage 11)
// ---------------------------------------------------------------------------

export interface OfferExpiryRunReport {
  scanned: number;
  expiredCount: number;
  skippedCount: number;
  expiredAssignmentIds: string[];
}

export async function expireDueDeliveryOffers(options: {
  now?: Date;
  batchLimit?: number;
  correlationId: CorrelationId;
}): Promise<OfferExpiryRunReport> {
  const now = options.now ?? new Date();
  const batchLimit = options.batchLimit ?? 50;
  const dueOffers = await listDueOpenAssignments(now, batchLimit);

  const report: OfferExpiryRunReport = {
    scanned: dueOffers.length,
    expiredCount: 0,
    skippedCount: 0,
    expiredAssignmentIds: [],
  };

  for (const offer of dueOffers) {
    let didExpire = false;

    await withTransaction(async (session) => {
      const expiredAssignment = await expireOpenAssignmentAtomic({
        assignmentId: offer._id,
        now,
        session,
      });
      if (!expiredAssignment) {
        return;
      }

      const clearedOrder = await clearExpiredOfferReferenceFromOrderAtomic({
        orderId: offer.orderId,
        assignmentId: offer._id,
        session,
      });

      await appendAuditLog(
        {
          actorType: 'System',
          action: 'assignment.expired',
          entityType: 'DeliveryAssignment',
          entityId: expiredAssignment._id.toHexString(),
          before: {
            status: 'Open',
            version: offer.version,
          },
          after: {
            status: 'Expired',
            version: expiredAssignment.version,
            orderId: offer.orderId.toHexString(),
            orderVersion: clearedOrder?.version ?? null,
          },
          reason: 'Delivery offer window elapsed without courier claim',
          correlationId: options.correlationId,
          operationKey: `offer-expiry:${expiredAssignment._id.toHexString()}:v${expiredAssignment.version}`,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `dispatch-expired:${expiredAssignment._id.toHexString()}:v${expiredAssignment.version}`,
          eventType: 'dispatch.assignment_revoked',
          aggregateType: 'DeliveryAssignment',
          aggregateId: expiredAssignment._id.toHexString(),
          aggregateVersion: expiredAssignment.version,
          audience: {
            kind: 'role',
            role: 'delivery',
          },
          payload: {
            assignmentId: expiredAssignment._id.toHexString(),
            orderId: offer.orderId.toHexString(),
            reason: 'Offer expired',
            revokedAt: now.toISOString(),
            formerCourierId: null,
          },
        },
        session,
      );

      didExpire = true;
    });

    if (didExpire) {
      report.expiredCount += 1;
      report.expiredAssignmentIds.push(offer._id.toHexString());
    } else {
      report.skippedCount += 1;
    }
  }

  return report;
}

// ---------------------------------------------------------------------------
// Stage 12 Courier Lifecycle Replay Helper
// ---------------------------------------------------------------------------

async function tryReplayCourierLifecycleCommand(params: {
  operationKey: string;
  requestHash: string;
  courierId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  allowFailedAssignmentReplay: boolean;
  session?: PersistenceSession;
}): Promise<OrderCommandResultDto | null> {
  const existing = await findAuditLogByOperationKey(params.operationKey, params.session);
  if (!existing) {
    return null;
  }

  const after = existing.after ?? {};
  if (after['requestHash'] !== params.requestHash) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'This Idempotency-Key was already used with different request parameters.',
    });
  }

  const [liveCourier, liveAssignment] = await Promise.all([
    findUserByIdLean(params.courierId, params.session),
    findDeliveryAssignmentByIdLean(params.assignmentId, params.session),
  ]);

  if (!liveCourier || liveCourier.status === 'Suspended') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This courier account is suspended.',
    });
  }
  if (liveCourier.role !== 'delivery' || liveCourier.status !== 'Active') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Active courier access is required.',
    });
  }

  if (
    !liveAssignment ||
    !liveAssignment.assignedTo?.equals(liveCourier._id) ||
    liveAssignment.status === 'Cancelled' ||
    liveAssignment.status === 'Expired'
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This delivery assignment is no longer assigned to your courier account.',
    });
  }

  if (!params.allowFailedAssignmentReplay && liveAssignment.status === 'Failed') {
    const liveOrder = await findOrderByIdLean(liveAssignment.orderId, params.session);
    if (!liveOrder || !liveOrder.currentAssignmentId?.equals(liveAssignment._id)) {
      throw new DispatchDomainError({
        httpStatus: 409,
        code: 'ASSIGNMENT_REVOKED',
        message: 'This delivery assignment is no longer active.',
      });
    }
  }

  const parsed = OrderCommandResultDtoSchema.safeParse(after['result']);
  if (!parsed.success) {
    throw new DispatchDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Stored dispatch lifecycle replay payload is invalid.',
    });
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------
// API-056 POST /api/delivery/assignments/:id/pickup
// ---------------------------------------------------------------------------

export async function pickupCourierAssignmentService(
  courierId: string,
  rawAssignmentId: string,
  rawInput: unknown,
  ctx: DispatchCommandContext,
  hooks?: DispatchCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const courier = await assertActiveVerifiedCourier(courierId);

  const parsedAssignmentId = ObjectIdSchema.safeParse(rawAssignmentId);
  if (!parsedAssignmentId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found.',
    });
  }

  const parsedInput = CourierPickupInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Pickup confirmation payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input = parsedInput.data;

  const assignmentObjId = new Types.ObjectId(parsedAssignmentId.data);
  const requestHash = await computeDispatchCommandPayloadHash(
    'courier.pickup',
    assignmentObjId.toHexString(),
    { expectedVersion: input.expectedVersion },
  );
  const operationKey = buildDispatchCommandOperationKey(
    'courier-pickup',
    assignmentObjId,
    courier._id,
    idempotencyKey,
  );

  const preReplay = await tryReplayCourierLifecycleCommand({
    operationKey,
    requestHash,
    courierId: courier._id,
    assignmentId: assignmentObjId,
    allowFailedAssignmentReplay: false,
  });
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  const now = ctx.now ?? new Date();
  let output: { result: OrderCommandResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayCourierLifecycleCommand({
        operationKey,
        requestHash,
        courierId: courier._id,
        assignmentId: assignmentObjId,
        allowFailedAssignmentReplay: false,
        session,
      });
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const [txCourier, txAssignment] = await Promise.all([
        findUserByIdLean(courier._id, session),
        findDeliveryAssignmentByIdLean(assignmentObjId, session),
      ]);

      if (!txCourier || txCourier.status === 'Suspended') {
        throw new DispatchDomainError({
          httpStatus: 403,
          code: 'ACCOUNT_SUSPENDED',
          message: 'This courier account is suspended.',
        });
      }
      if (!txAssignment) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'ASSIGNMENT_NOT_FOUND',
          message: 'Delivery assignment was not found.',
        });
      }

      const txOrder = await findOrderByIdLean(txAssignment.orderId, session);
      if (!txOrder) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order for this assignment was not found.',
        });
      }

      const rule = evaluateCourierPickupRule({
        order: txOrder,
        assignment: txAssignment,
        courierId: txCourier._id,
      });
      if (!rule.allowed) {
        throw new DispatchDomainError({
          httpStatus: rule.httpStatus,
          code: rule.code,
          currentVersion: txAssignment.version,
          message: rule.message,
        });
      }

      if (txAssignment.version !== input.expectedVersion) {
        throwVersionConflict('DeliveryAssignment', input.expectedVersion, txAssignment.version);
      }

      const updatedAssignment = await markAssignmentPickedUpAtomic({
        assignmentId: txAssignment._id,
        orderId: txOrder._id,
        courierId: txCourier._id,
        expectedVersion: input.expectedVersion,
        now,
        session,
      });
      if (!updatedAssignment) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Assignment state changed concurrently during pickup confirmation.',
        });
      }

      const updatedOrder = await markOrderPickedUpAtomic({
        orderId: txOrder._id,
        assignmentId: updatedAssignment._id,
        courierId: txCourier._id,
        now,
        session,
      });
      if (!updatedOrder) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Order state changed concurrently during pickup confirmation.',
        });
      }

      await appendOrderStatusHistory(
        {
          orderId: updatedOrder._id,
          fromStatus: 'Assigned',
          toStatus: 'PickedUp',
          actorType: 'User',
          actorId: txCourier._id,
          reason: `Physical pickup confirmed by courier ${txCourier.name}`,
          assignmentId: updatedAssignment._id,
          orderVersion: updatedOrder.version,
          operationKey: `order-hist:pickup:${updatedAssignment._id.toHexString()}:v${updatedOrder.version}`,
          occurredAt: now,
        },
        session,
      );

      const commandResult = toOrderCommandResultDto({
        order: updatedOrder,
        assignment: toAssignmentSummaryDto(updatedAssignment, txCourier.name),
      });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: txCourier._id.toHexString(),
          action: 'assignment.picked_up',
          entityType: 'DeliveryAssignment',
          entityId: updatedAssignment._id.toHexString(),
          before: {
            assignmentStatus: txAssignment.status,
            custodyStatus: txAssignment.custodyStatus,
            assignmentVersion: txAssignment.version,
            orderStatus: txOrder.orderStatus,
            orderVersion: txOrder.version,
          },
          after: {
            requestHash,
            result: commandResult,
            custodyStatus: updatedAssignment.custodyStatus,
            pickedUpAt: now.toISOString(),
            assignmentVersion: updatedAssignment.version,
            orderStatus: updatedOrder.orderStatus,
            orderVersion: updatedOrder.version,
          },
          reason: `Courier ${txCourier.name} confirmed physical pickup`,
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `order-picked-up:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          eventType: 'orders.picked_up',
          aggregateType: 'Order',
          aggregateId: updatedOrder._id.toHexString(),
          aggregateVersion: updatedOrder.version,
          audience: {
            kind: 'assignment',
            assignmentId: updatedAssignment._id.toHexString(),
            userIds: [updatedOrder.customerId.toHexString(), txCourier._id.toHexString()],
          },
          payload: {
            orderId: updatedOrder._id.toHexString(),
            orderNumber: updatedOrder.orderNumber,
            orderStatus: updatedOrder.orderStatus,
            assignmentId: updatedAssignment._id.toHexString(),
            pickedUpAt: now.toISOString(),
            version: updatedOrder.version,
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: updatedOrder.customerId,
          type: 'orders.picked_up',
          title: `Order ${updatedOrder.orderNumber} picked up`,
          body: `Your courier has picked up order ${updatedOrder.orderNumber} from the store.`,
          resourceType: 'Order',
          resourceId: updatedOrder._id,
          eventId: `order-picked-up:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
        },
        session,
      );

      await hooks?.beforeTransactionCommit?.();
      output = { result: commandResult, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayCourierLifecycleCommand({
        operationKey,
        requestHash,
        courierId: courier._id,
        assignmentId: assignmentObjId,
        allowFailedAssignmentReplay: false,
      });
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
    }
    throw error;
  }

  if (!output) {
    throw new Error('Pickup confirmation completed without output.');
  }
  return output;
}

// ---------------------------------------------------------------------------
// API-057 POST /api/delivery/assignments/:id/start
// ---------------------------------------------------------------------------

export async function startCourierTripService(
  courierId: string,
  rawAssignmentId: string,
  rawInput: unknown,
  ctx: DispatchCommandContext,
  hooks?: DispatchCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const courier = await assertActiveVerifiedCourier(courierId);

  const parsedAssignmentId = ObjectIdSchema.safeParse(rawAssignmentId);
  if (!parsedAssignmentId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found.',
    });
  }

  const parsedInput = CourierStartTripInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Trip start payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input = parsedInput.data;

  const assignmentObjId = new Types.ObjectId(parsedAssignmentId.data);
  const requestHash = await computeDispatchCommandPayloadHash(
    'courier.start',
    assignmentObjId.toHexString(),
    { expectedVersion: input.expectedVersion },
  );
  const operationKey = buildDispatchCommandOperationKey(
    'courier-start',
    assignmentObjId,
    courier._id,
    idempotencyKey,
  );

  const preReplay = await tryReplayCourierLifecycleCommand({
    operationKey,
    requestHash,
    courierId: courier._id,
    assignmentId: assignmentObjId,
    allowFailedAssignmentReplay: false,
  });
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  // Fail closed BEFORE mutating state if OTP encryption/HMAC keys are unavailable or too short.
  const otpKeys = assertOtpCryptoKeysConfigured({
    otpEncryptionKey: ctx.otpEncryptionKey,
    otpHmacKey: ctx.otpHmacKey,
  });

  const now = ctx.now ?? new Date();
  const otpTtlMinutes = ctx.otpTtlMinutes ?? DEFAULT_DELIVERY_OTP_TTL_MINUTES;
  const otpMaxAttempts = ctx.otpMaxAttempts ?? DEFAULT_DELIVERY_OTP_MAX_ATTEMPTS;
  let output: { result: OrderCommandResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayCourierLifecycleCommand({
        operationKey,
        requestHash,
        courierId: courier._id,
        assignmentId: assignmentObjId,
        allowFailedAssignmentReplay: false,
        session,
      });
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const [txCourier, txAssignment] = await Promise.all([
        findUserByIdLean(courier._id, session),
        findDeliveryAssignmentByIdLean(assignmentObjId, session),
      ]);

      if (!txCourier || txCourier.status === 'Suspended') {
        throw new DispatchDomainError({
          httpStatus: 403,
          code: 'ACCOUNT_SUSPENDED',
          message: 'This courier account is suspended.',
        });
      }
      if (!txAssignment) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'ASSIGNMENT_NOT_FOUND',
          message: 'Delivery assignment was not found.',
        });
      }

      const txOrder = await findOrderByIdLean(txAssignment.orderId, session);
      if (!txOrder) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order for this assignment was not found.',
        });
      }

      const rule = evaluateCourierStartTripRule({
        order: txOrder,
        assignment: txAssignment,
        courierId: txCourier._id,
      });
      if (!rule.allowed) {
        throw new DispatchDomainError({
          httpStatus: rule.httpStatus,
          code: rule.code,
          currentVersion: txAssignment.version,
          message: rule.message,
        });
      }

      if (txAssignment.version !== input.expectedVersion) {
        throwVersionConflict('DeliveryAssignment', input.expectedVersion, txAssignment.version);
      }

      const existingOtp = await findDeliveryOtpByAssignmentIdLean(txAssignment._id, session);
      if (existingOtp) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'INVALID_TRANSITION',
          message: 'A delivery verification OTP record already exists for this assignment.',
        });
      }

      const otpCode = generateSixDigitDeliveryOtp();
      const protectedOtp = encryptAndProtectDeliveryOtp({
        code: otpCode,
        orderId: txOrder._id.toHexString(),
        assignmentId: txAssignment._id.toHexString(),
        customerId: txOrder.customerId.toHexString(),
        otpEncryptionKey: otpKeys.otpEncryptionKey,
        otpHmacKey: otpKeys.otpHmacKey,
        ...(ctx.otpEncryptionKeyId ? { encryptionKeyId: ctx.otpEncryptionKeyId } : {}),
        ...(ctx.otpHmacKeyId ? { verifierKeyId: ctx.otpHmacKeyId } : {}),
        codeVersion: 1,
      });

      const updatedAssignment = await markAssignmentStartedAtomic({
        assignmentId: txAssignment._id,
        orderId: txOrder._id,
        courierId: txCourier._id,
        expectedVersion: input.expectedVersion,
        now,
        session,
      });
      if (!updatedAssignment) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Assignment state changed concurrently while starting delivery trip.',
        });
      }

      const updatedOrder = await markOrderOutForDeliveryAtomic({
        orderId: txOrder._id,
        assignmentId: updatedAssignment._id,
        courierId: txCourier._id,
        now,
        session,
      });
      if (!updatedOrder) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Order state changed concurrently while starting delivery trip.',
        });
      }

      await createDeliveryOtpDocument(
        {
          orderId: updatedOrder._id,
          assignmentId: updatedAssignment._id,
          customerId: updatedOrder.customerId,
          ciphertext: protectedOtp.ciphertext,
          nonce: protectedOtp.nonce,
          authTag: protectedOtp.authTag,
          verifier: protectedOtp.verifier,
          encryptionKeyId: protectedOtp.encryptionKeyId,
          verifierKeyId: protectedOtp.verifierKeyId,
          codeVersion: protectedOtp.codeVersion,
          generatedAt: now,
          expiresAt: new Date(now.getTime() + otpTtlMinutes * 60_000),
          maxAttempts: otpMaxAttempts,
        },
        session,
      );

      await appendOrderStatusHistory(
        {
          orderId: updatedOrder._id,
          fromStatus: 'PickedUp',
          toStatus: 'OutForDelivery',
          actorType: 'User',
          actorId: txCourier._id,
          reason: `Delivery trip started by courier ${txCourier.name}`,
          assignmentId: updatedAssignment._id,
          orderVersion: updatedOrder.version,
          operationKey: `order-hist:start:${updatedAssignment._id.toHexString()}:v${updatedOrder.version}`,
          occurredAt: now,
        },
        session,
      );

      const commandResult = toOrderCommandResultDto({
        order: updatedOrder,
        assignment: toAssignmentSummaryDto(updatedAssignment, txCourier.name),
      });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: txCourier._id.toHexString(),
          action: 'assignment.started',
          entityType: 'DeliveryAssignment',
          entityId: updatedAssignment._id.toHexString(),
          before: {
            orderStatus: txOrder.orderStatus,
            orderVersion: txOrder.version,
            assignmentVersion: txAssignment.version,
          },
          after: {
            requestHash,
            result: commandResult,
            startedAt: now.toISOString(),
            otpProvisioned: true,
            orderStatus: updatedOrder.orderStatus,
            orderVersion: updatedOrder.version,
            assignmentVersion: updatedAssignment.version,
          },
          reason: `Courier ${txCourier.name} started delivery trip and provisioned protected OTP`,
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `order-out-for-delivery:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          eventType: 'orders.out_for_delivery',
          aggregateType: 'Order',
          aggregateId: updatedOrder._id.toHexString(),
          aggregateVersion: updatedOrder.version,
          audience: {
            kind: 'assignment',
            assignmentId: updatedAssignment._id.toHexString(),
            userIds: [updatedOrder.customerId.toHexString(), txCourier._id.toHexString()],
          },
          payload: {
            orderId: updatedOrder._id.toHexString(),
            orderNumber: updatedOrder.orderNumber,
            orderStatus: updatedOrder.orderStatus,
            assignmentId: updatedAssignment._id.toHexString(),
            startedAt: now.toISOString(),
            version: updatedOrder.version,
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: updatedOrder.customerId,
          type: 'orders.out_for_delivery',
          title: `Order ${updatedOrder.orderNumber} out for delivery`,
          body: `Your order ${updatedOrder.orderNumber} is on the way. View your order details for live status and handover details.`,
          resourceType: 'Order',
          resourceId: updatedOrder._id,
          eventId: `order-out-for-delivery:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
        },
        session,
      );

      await hooks?.beforeTransactionCommit?.();
      output = { result: commandResult, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayCourierLifecycleCommand({
        operationKey,
        requestHash,
        courierId: courier._id,
        assignmentId: assignmentObjId,
        allowFailedAssignmentReplay: false,
      });
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
    }
    throw error;
  }

  if (!output) {
    throw new Error('Trip start completed without output.');
  }
  return output;
}

// ---------------------------------------------------------------------------
// API-058 POST /api/delivery/assignments/:id/fail
// ---------------------------------------------------------------------------

export async function failCourierDeliveryService(
  courierId: string,
  rawAssignmentId: string,
  rawInput: unknown,
  ctx: DispatchCommandContext,
  hooks?: DispatchCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const courier = await assertActiveVerifiedCourier(courierId);

  const parsedAssignmentId = ObjectIdSchema.safeParse(rawAssignmentId);
  if (!parsedAssignmentId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found.',
    });
  }

  const parsedInput = CourierFailDeliveryInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Delivery failure payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input = parsedInput.data;

  const assignmentObjId = new Types.ObjectId(parsedAssignmentId.data);
  const requestHash = await computeDispatchCommandPayloadHash(
    'courier.fail',
    assignmentObjId.toHexString(),
    {
      expectedVersion: input.expectedVersion,
      reasonType: input.reasonType,
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    },
  );
  const operationKey = buildDispatchCommandOperationKey(
    'courier-fail',
    assignmentObjId,
    courier._id,
    idempotencyKey,
  );

  const preReplay = await tryReplayCourierLifecycleCommand({
    operationKey,
    requestHash,
    courierId: courier._id,
    assignmentId: assignmentObjId,
    allowFailedAssignmentReplay: true,
  });
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  const now = ctx.now ?? new Date();
  const formattedFailureReason = input.notes?.trim()
    ? `${input.reasonType}: ${input.notes.trim()}`
    : input.reasonType;
  let output: { result: OrderCommandResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayCourierLifecycleCommand({
        operationKey,
        requestHash,
        courierId: courier._id,
        assignmentId: assignmentObjId,
        allowFailedAssignmentReplay: true,
        session,
      });
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const [txCourier, txAssignment] = await Promise.all([
        findUserByIdLean(courier._id, session),
        findDeliveryAssignmentByIdLean(assignmentObjId, session),
      ]);

      if (!txCourier || txCourier.status === 'Suspended') {
        throw new DispatchDomainError({
          httpStatus: 403,
          code: 'ACCOUNT_SUSPENDED',
          message: 'This courier account is suspended.',
        });
      }
      if (!txAssignment) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'ASSIGNMENT_NOT_FOUND',
          message: 'Delivery assignment was not found.',
        });
      }

      const txOrder = await findOrderByIdLean(txAssignment.orderId, session);
      if (!txOrder) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order for this assignment was not found.',
        });
      }

      const rule = evaluateCourierFailRule({
        order: txOrder,
        assignment: txAssignment,
        courierId: txCourier._id,
      });
      if (!rule.allowed) {
        throw new DispatchDomainError({
          httpStatus: rule.httpStatus,
          code: rule.code,
          currentVersion: txAssignment.version,
          message: rule.message,
        });
      }

      if (txAssignment.version !== input.expectedVersion) {
        throwVersionConflict('DeliveryAssignment', input.expectedVersion, txAssignment.version);
      }

      const failedAssignment = await failDeliveryAssignmentAtomic({
        assignmentId: txAssignment._id,
        orderId: txOrder._id,
        courierId: txCourier._id,
        expectedVersion: input.expectedVersion,
        reasonType: input.reasonType,
        failureReason: formattedFailureReason,
        now,
        session,
      });
      if (!failedAssignment) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Assignment state changed concurrently while recording delivery failure.',
        });
      }

      const updatedOrder = await markOrderDeliveryFailedAtomic({
        orderId: txOrder._id,
        assignmentId: failedAssignment._id,
        courierId: txCourier._id,
        session,
      });
      if (!updatedOrder) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Order state changed concurrently while recording delivery failure.',
        });
      }

      await invalidateDeliveryOtpByAssignmentAtomic({
        assignmentId: failedAssignment._id,
        now,
        session,
      });

      await appendOrderStatusHistory(
        {
          orderId: updatedOrder._id,
          fromStatus: txOrder.orderStatus,
          toStatus: 'DeliveryFailed',
          actorType: 'User',
          actorId: txCourier._id,
          reason: formattedFailureReason,
          assignmentId: failedAssignment._id,
          orderVersion: updatedOrder.version,
          operationKey: `order-hist:fail:${failedAssignment._id.toHexString()}:v${updatedOrder.version}`,
          occurredAt: now,
        },
        session,
      );

      const commandResult = toOrderCommandResultDto({
        order: updatedOrder,
        assignment: toAssignmentSummaryDto(failedAssignment, txCourier.name),
      });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: txCourier._id.toHexString(),
          action: 'assignment.failed',
          entityType: 'DeliveryAssignment',
          entityId: failedAssignment._id.toHexString(),
          before: {
            assignmentStatus: txAssignment.status,
            custodyStatus: txAssignment.custodyStatus,
            orderStatus: txOrder.orderStatus,
            assignmentVersion: txAssignment.version,
            orderVersion: txOrder.version,
          },
          after: {
            requestHash,
            result: commandResult,
            assignmentStatus: failedAssignment.status,
            custodyStatus: failedAssignment.custodyStatus,
            failureReasonType: input.reasonType,
            failureReason: formattedFailureReason,
            failedAt: now.toISOString(),
            courierLockPreserved: true,
            orderStatus: updatedOrder.orderStatus,
            assignmentVersion: failedAssignment.version,
            orderVersion: updatedOrder.version,
          },
          reason: formattedFailureReason,
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `order-delivery-failed:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          eventType: 'orders.delivery_failed',
          aggregateType: 'Order',
          aggregateId: updatedOrder._id.toHexString(),
          aggregateVersion: updatedOrder.version,
          audience: {
            kind: 'assignment',
            assignmentId: failedAssignment._id.toHexString(),
            userIds: [updatedOrder.customerId.toHexString(), txCourier._id.toHexString()],
          },
          payload: {
            orderId: updatedOrder._id.toHexString(),
            orderNumber: updatedOrder.orderNumber,
            orderStatus: updatedOrder.orderStatus,
            assignmentId: failedAssignment._id.toHexString(),
            formerCourierId: txCourier._id.toHexString(),
            reasonType: input.reasonType,
            failureReason: formattedFailureReason,
            failedAt: now.toISOString(),
            version: updatedOrder.version,
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: updatedOrder.customerId,
          type: 'orders.delivery_failed',
          title: `Delivery update for ${updatedOrder.orderNumber}`,
          body: `Delivery could not be completed for order ${updatedOrder.orderNumber}. Support is reviewing next steps.`,
          resourceType: 'Order',
          resourceId: updatedOrder._id,
          eventId: `order-delivery-failed:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
        },
        session,
      );

      await notifyActiveAdminsWithOutbox(
        {
          baseEventId: `dispatch-delivery-failed:${failedAssignment._id.toHexString()}:v${failedAssignment.version}`,
          type: 'dispatch.delivery_failed',
          title: `Delivery failed for ${updatedOrder.orderNumber}`,
          body: `Order ${updatedOrder.orderNumber} reported failed delivery and requires custody resolution.`,
          resourceType: 'Order',
          resourceId: updatedOrder._id,
        },
        session,
      );

      await hooks?.beforeTransactionCommit?.();
      output = { result: commandResult, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayCourierLifecycleCommand({
        operationKey,
        requestHash,
        courierId: courier._id,
        assignmentId: assignmentObjId,
        allowFailedAssignmentReplay: true,
      });
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
    }
    throw error;
  }

  if (!output) {
    throw new Error('Delivery failure recording completed without output.');
  }
  return output;
}

// ---------------------------------------------------------------------------
// API-049 POST /api/admin/orders/:id/actions/resolve-failure
// ---------------------------------------------------------------------------

export async function resolveAdminFailureService(
  adminId: string,
  rawOrderId: string,
  rawInput: unknown,
  ctx: DispatchCommandContext,
  hooks?: DispatchCommandHooks,
): Promise<{ result: OrderCommandResultDto; replayed: boolean }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const admin = await assertActiveAdminForDispatch(adminId);

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const parsedInput = AdminResolveFailureInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'VALIDATION_ERROR',
      'Failure resolution payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input = parsedInput.data;

  const initialOrder = await findOrderByIdLean(parsedOrderId.data);
  if (!initialOrder) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order not found.',
    });
  }

  const requestHash = await computeDispatchCommandPayloadHash(
    'admin.resolve_failure',
    initialOrder._id.toHexString(),
    {
      assignmentId: input.assignmentId,
      decision: input.decision,
      items: input.items,
      reason: input.reason,
      expectedVersion: input.expectedVersion,
    },
  );
  const operationKey = buildDispatchCommandOperationKey(
    'admin-resolve-failure',
    initialOrder._id,
    admin._id,
    idempotencyKey,
  );

  const preReplay = await tryReplayAdminDispatchResult(operationKey, requestHash);
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  const now = ctx.now ?? new Date();
  const trimmedReason = input.reason.trim();
  let output: { result: OrderCommandResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayAdminDispatchResult(operationKey, requestHash, session);
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const [txOrder, txAssignment, txReservation] = await Promise.all([
        findOrderByIdLean(initialOrder._id, session),
        findDeliveryAssignmentByIdLean(input.assignmentId, session),
        findInventoryReservationByOrderId(initialOrder._id, session),
      ]);

      if (!txOrder) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order not found.',
        });
      }

      const rule = evaluateAdminResolveFailureRule({
        order: txOrder,
        assignment: txAssignment,
      });
      if (!rule.allowed || !txAssignment) {
        throw new DispatchDomainError({
          httpStatus: rule.allowed ? 404 : rule.httpStatus,
          code: rule.allowed ? 'ASSIGNMENT_NOT_FOUND' : rule.code,
          currentVersion: txOrder.version,
          message: rule.allowed ? 'Delivery assignment not found.' : rule.message,
        });
      }

      if (txOrder.version !== input.expectedVersion) {
        throwVersionConflict('Order', input.expectedVersion, txOrder.version);
      }

      const reconciliation = reconcileFailureResolutionItems({
        orderItems: txOrder.items,
        inputItems: input.items,
      });
      if (!reconciliation.valid) {
        throw new DispatchDomainError({
          httpStatus: 400,
          code: reconciliation.code,
          message: reconciliation.message,
        });
      }

      const sortedReconciled = [...reconciliation.items].sort((a, b) =>
        a.productId.localeCompare(b.productId),
      );
      const reservationId = txReservation?._id ?? txOrder.reservationId;
      const formerCourierId = txAssignment.assignedTo;
      const formerCourier = formerCourierId
        ? await findUserByIdLean(formerCourierId, session)
        : null;

      let updatedOrder: OrderRecord | null = null;
      let resolvedRefund: RefundRecord | undefined;

      const isCustodyOverride =
        txOrder.orderStatus === 'PickedUp' || txOrder.orderStatus === 'OutForDelivery';

      if (input.decision === 'Retry') {
        for (const item of sortedReconciled) {
          if (item.replacementNeededQty > 0) {
            const productObjId = new Types.ObjectId(item.productId);
            const deductRes = await deductUnreservedGroceryOnHandAtomic({
              productId: productObjId,
              quantity: item.replacementNeededQty,
              actorId: admin._id,
              session,
            });
            if (!deductRes.deducted) {
              throw new DispatchDomainError({
                httpStatus: 409,
                code: 'REPLACEMENT_STOCK_UNAVAILABLE',
                message: `Insufficient unreserved stock to replace ${item.replacementNeededQty} damaged/missing unit(s) of "${item.name}" for retry.`,
              });
            }

            await appendInventoryMovement(
              {
                productId: productObjId,
                orderId: txOrder._id,
                reservationId,
                type: 'Damage',
                onHandDelta: -item.replacementNeededQty,
                reservedDelta: 0,
                onHandAfter: deductRes.item.onHand,
                reservedAfter: deductRes.item.reserved,
                operationKey: `failure-retry-damage:${txOrder._id.toHexString()}:${txAssignment._id.toHexString()}:${item.productId}`,
                actorType: 'User',
                actorId: admin._id,
                reason: `Replacement deduction on failed delivery retry (damaged=${item.damagedQty}, missing=${item.missingQty}): ${trimmedReason}`,
                occurredAt: now,
              },
              session,
            );
          }
        }

        updatedOrder = await revertOrderAfterFailureRetryAtomic({
          orderId: txOrder._id,
          assignmentId: txAssignment._id,
          expectedVersion: input.expectedVersion,
          allowCustodyHeldOverride: isCustodyOverride,
          session,
        });
      } else {
        for (const item of sortedReconciled) {
          const productObjId = new Types.ObjectId(item.productId);
          let currentOnHand: number | null = null;
          let currentReserved: number | null = null;

          if (item.returnedSellableQty > 0) {
            const returnRes = await returnGroceryItemOnHandAtomic({
              productId: productObjId,
              quantity: item.returnedSellableQty,
              actorId: admin._id,
              session,
            });
            if (!returnRes.returned) {
              throw new Error(`Product ${item.productId} missing while returning sellable stock.`);
            }
            currentOnHand = returnRes.item.onHand;
            currentReserved = returnRes.item.reserved;

            await appendInventoryMovement(
              {
                productId: productObjId,
                orderId: txOrder._id,
                reservationId,
                type: 'Return',
                onHandDelta: item.returnedSellableQty,
                reservedDelta: 0,
                onHandAfter: returnRes.item.onHand,
                reservedAfter: returnRes.item.reserved,
                operationKey: `failure-cancel-return:${txOrder._id.toHexString()}:${txAssignment._id.toHexString()}:${item.productId}`,
                actorType: 'User',
                actorId: admin._id,
                reason: `Returned sellable goods after failed delivery cancellation: ${trimmedReason}`,
                occurredAt: now,
              },
              session,
            );
          }

          if (item.replacementNeededQty > 0) {
            if (currentOnHand === null || currentReserved === null) {
              const productDoc = await findGroceryItemByIdLean(productObjId, session);
              if (!productDoc) {
                throw new Error(`Product ${item.productId} missing while recording damage ledger.`);
              }
              currentOnHand = productDoc.onHand;
              currentReserved = productDoc.reserved;
            }

            await appendInventoryMovement(
              {
                productId: productObjId,
                orderId: txOrder._id,
                reservationId,
                type: 'Damage',
                onHandDelta: 0,
                reservedDelta: 0,
                onHandAfter: currentOnHand,
                reservedAfter: currentReserved,
                operationKey: `failure-cancel-damage:${txOrder._id.toHexString()}:${txAssignment._id.toHexString()}:${item.productId}`,
                actorType: 'User',
                actorId: admin._id,
                reason: `Unrecoverable failed-delivery goods (${item.replacementNeededQty} units: damaged=${item.damagedQty}, missing=${item.missingQty}): ${trimmedReason}`,
                occurredAt: now,
              },
              session,
            );
          }
        }

        let targetPaymentStatus: 'RefundPending' | null = null;
        if (txOrder.paymentMethod === 'stripe') {
          const primaryAttempt =
            (txOrder.primaryPaymentAttemptId
              ? await findPaymentAttemptByIdLean(txOrder.primaryPaymentAttemptId, session)
              : null) ?? (await findPrimaryPaidAttemptForOrder(txOrder._id, session));

          const paidAttempt =
            primaryAttempt && primaryAttempt.status === 'Paid'
              ? primaryAttempt
              : txOrder.paymentStatus === 'Paid'
                ? await findLatestPaymentAttemptForOrder(txOrder._id, session)
                : null;

          if (paidAttempt && paidAttempt.status === 'Paid') {
            const refundRes = await upsertFullRefundObligationAtomic(
              {
                orderId: txOrder._id,
                paymentAttemptId: paidAttempt._id,
                customerId: txOrder.customerId,
                reasonType: 'FailedDelivery',
                reason: trimmedReason,
                amountMinor: paidAttempt.settledAmountMinor ?? txOrder.pricing.totalMinor,
                currency: paidAttempt.currency,
                initiatedBy: admin._id,
              },
              session,
            );
            resolvedRefund = refundRes.record;
            targetPaymentStatus = 'RefundPending';

            await enqueueOperationJob(
              {
                jobType: 'RefundSubmit',
                operationKey: `refund-submit:${resolvedRefund._id.toHexString()}:v${resolvedRefund.providerOperationVersion}`,
                aggregateType: 'Refund',
                aggregateId: resolvedRefund._id.toHexString(),
                payload: {
                  refundId: resolvedRefund._id.toHexString(),
                  orderId: txOrder._id.toHexString(),
                  paymentAttemptId: paidAttempt._id.toHexString(),
                  providerIdempotencyKey: resolvedRefund.providerIdempotencyKey,
                  providerOperationVersion: resolvedRefund.providerOperationVersion,
                },
              },
              session,
            );
          }
        }

        updatedOrder = await cancelOrderAfterFailureAtomic({
          orderId: txOrder._id,
          assignmentId: txAssignment._id,
          expectedVersion: input.expectedVersion,
          reason: trimmedReason,
          adminId: admin._id,
          targetPaymentStatus,
          allowCustodyHeldOverride: isCustodyOverride,
          now,
          session,
        });
      }

      if (!updatedOrder) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Order state or version changed concurrently while resolving delivery failure.',
        });
      }

      if (isCustodyOverride) {
        await invalidateDeliveryOtpByAssignmentAtomic({
          assignmentId: txAssignment._id,
          now,
          session,
        });
      }

      const resolvedAssignment = await resolveFailedAssignmentCustodyAtomic({
        assignmentId: txAssignment._id,
        orderId: txOrder._id,
        decision: input.decision,
        items: sortedReconciled.map((item) => ({
          productId: new Types.ObjectId(item.productId),
          returnedSellableQty: item.returnedSellableQty,
          damagedQty: item.damagedQty,
          missingQty: item.missingQty,
        })),
        reason: trimmedReason,
        adminId: admin._id,
        allowCustodyHeldOverride: isCustodyOverride,
        now,
        session,
      });
      if (!resolvedAssignment) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'CUSTODY_MISMATCH',
          message: 'Failed assignment custody state changed concurrently during resolution.',
        });
      }

      if (formerCourierId) {
        const releasedLock = await releaseCourierTripLockAtomic({
          courierId: formerCourierId,
          orderId: txOrder._id,
          assignmentId: txAssignment._id,
          session,
        });
        if (!releasedLock) {
          throw new DispatchDomainError({
            httpStatus: 409,
            code: 'CUSTODY_MISMATCH',
            message: 'Courier trip lock no longer matches the failed assignment.',
          });
        }
      }

      await appendOrderStatusHistory(
        {
          orderId: updatedOrder._id,
          fromStatus: txOrder.orderStatus,
          toStatus: updatedOrder.orderStatus,
          actorType: 'User',
          actorId: admin._id,
          reason: trimmedReason,
          assignmentId: resolvedAssignment._id,
          orderVersion: updatedOrder.version,
          operationKey: `order-hist:resolve-failure:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          occurredAt: now,
        },
        session,
      );

      const commandResult = toOrderCommandResultDto({
        order: updatedOrder,
        assignment: toAssignmentSummaryDto(resolvedAssignment, formerCourier?.name ?? null),
        ...(resolvedRefund ? { refund: resolvedRefund } : {}),
      });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: admin._id.toHexString(),
          action:
            input.decision === 'Retry'
              ? 'order.failure_resolved_retry'
              : 'order.failure_resolved_cancel',
          entityType: 'Order',
          entityId: updatedOrder._id.toHexString(),
          before: {
            orderStatus: txOrder.orderStatus,
            custodyStatus: txAssignment.custodyStatus,
            orderVersion: txOrder.version,
          },
          after: {
            requestHash,
            result: commandResult,
            decision: input.decision,
            custodyStatus: resolvedAssignment.custodyStatus,
            items: sortedReconciled,
            refundId: resolvedRefund?._id.toHexString() ?? null,
            orderStatus: updatedOrder.orderStatus,
            orderVersion: updatedOrder.version,
          },
          reason: trimmedReason,
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `order-failure-resolved:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
          eventType: input.decision === 'Retry' ? 'orders.ready_for_pickup' : 'orders.cancelled',
          aggregateType: 'Order',
          aggregateId: updatedOrder._id.toHexString(),
          aggregateVersion: updatedOrder.version,
          audience: {
            kind: 'user',
            userIds: [updatedOrder.customerId.toHexString()],
          },
          payload: {
            orderId: updatedOrder._id.toHexString(),
            orderNumber: updatedOrder.orderNumber,
            orderStatus: updatedOrder.orderStatus,
            paymentStatus: updatedOrder.paymentStatus,
            refundId: resolvedRefund?._id.toHexString() ?? null,
            version: updatedOrder.version,
          },
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: updatedOrder.customerId,
          type: input.decision === 'Retry' ? 'orders.ready_for_pickup' : 'orders.cancelled',
          title:
            input.decision === 'Retry'
              ? `Order ${updatedOrder.orderNumber} scheduled for retry`
              : `Order ${updatedOrder.orderNumber} cancelled`,
          body:
            input.decision === 'Retry'
              ? `Your order ${updatedOrder.orderNumber} is ready for a new delivery attempt.`
              : `Your order ${updatedOrder.orderNumber} was cancelled after failed delivery review.`,
          resourceType: 'Order',
          resourceId: updatedOrder._id,
          eventId: `order-failure-resolved:${updatedOrder._id.toHexString()}:v${updatedOrder.version}`,
        },
        session,
      );

      if (resolvedRefund) {
        await createPersistentNotificationWithOutbox(
          {
            userId: updatedOrder.customerId,
            type: 'payments.refund_queued',
            title: `Refund queued for ${updatedOrder.orderNumber}`,
            body: `A full refund has been queued for order ${updatedOrder.orderNumber}.`,
            resourceType: 'Refund',
            resourceId: resolvedRefund._id,
            eventId: `refund-queued:${resolvedRefund._id.toHexString()}:v1`,
          },
          session,
        );
      }

      if (formerCourierId) {
        await createPersistentNotificationWithOutbox(
          {
            userId: formerCourierId,
            type: 'dispatch.custody_resolved',
            title: `Custody resolved for ${updatedOrder.orderNumber}`,
            body: `Failed delivery custody for order ${updatedOrder.orderNumber} has been resolved (${resolvedAssignment.custodyStatus}).`,
            resourceType: 'DeliveryAssignment',
            resourceId: resolvedAssignment._id,
            eventId: `custody-resolved:${resolvedAssignment._id.toHexString()}:v${resolvedAssignment.version}`,
          },
          session,
        );
      }

      await hooks?.beforeTransactionCommit?.();
      output = { result: commandResult, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayAdminDispatchResult(operationKey, requestHash);
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
    }
    throw error;
  }

  if (!output) {
    throw new Error('Failure resolution completed without output.');
  }
  return output;
}

// ---------------------------------------------------------------------------
// API-060 GET /api/orders/:id/tracking
// ---------------------------------------------------------------------------

export async function getOrderTrackingService(
  actorId: string,
  _actorRole: UserRole,
  rawOrderId: string,
  ctx: { now?: Date } = {},
): Promise<TrackingDto> {
  const parsedActorId = ObjectIdSchema.safeParse(actorId);
  if (!parsedActorId.success) {
    throw new DispatchDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }

  const actor = await findUserByIdLean(parsedActorId.data);
  if (!actor) {
    throw new DispatchDomainError({
      httpStatus: 401,
      code: 'UNAUTHENTICATED',
      message: 'Authentication is required.',
    });
  }
  if (actor.status === 'Suspended') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_SUSPENDED',
      message: 'This account has been suspended.',
    });
  }
  if (actor.status !== 'Active') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_NOT_ACTIVE',
      message: 'Active account status is required.',
    });
  }

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order tracking is unavailable.',
    });
  }

  const [order, storeSettings] = await Promise.all([
    findOrderByIdLean(parsedOrderId.data),
    getStoreSettingsLean(),
  ]);
  if (!order) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order tracking is unavailable.',
    });
  }

  const assignment = order.currentAssignmentId
    ? await findDeliveryAssignmentByIdLean(order.currentAssignmentId)
    : null;

  const access = evaluateOrderTrackingViewerAccess({
    actorId: actor._id.toHexString(),
    actorRole: actor.role,
    order: {
      orderCustomerId: order.customerId,
      orderStatus: order.orderStatus,
      orderCurrentAssignmentId: order.currentAssignmentId ?? null,
      orderDeliveryPartnerId: order.deliveryPartnerId ?? null,
      assignment: assignment
        ? {
            _id: assignment._id,
            status: assignment.status,
            isActive: assignment.isActive,
            assignedTo: assignment.assignedTo,
            custodyStatus: assignment.custodyStatus,
          }
        : null,
    },
  });

  if (!access.allowed) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order tracking is unavailable.',
    });
  }

  const now = ctx.now ?? new Date();
  const staleAfterSeconds = storeSettings?.staleLocationSeconds ?? 30;
  const connectionState = deriveTrackingConnectionState({
    orderStatus: order.orderStatus,
    assignmentStatus: assignment?.status ?? null,
    assignmentIsActive: assignment?.isActive ?? false,
    lastAcceptedAt: assignment?.latestLocation?.acceptedAt ?? null,
    startedAt: assignment?.startedAt ?? null,
    staleLocationSeconds: staleAfterSeconds,
    now,
  });

  const canShowLatestLocation =
    (connectionState === 'active' || connectionState === 'stale') &&
    order.orderStatus === 'OutForDelivery' &&
    assignment?.isActive === true &&
    assignment.status === 'Assigned' &&
    assignment.latestLocation !== null &&
    assignment.latestLocation !== undefined;

  const latestLocation =
    canShowLatestLocation && assignment?.latestLocation
      ? {
          lat: assignment.latestLocation.coordinates[1],
          lng: assignment.latestLocation.coordinates[0],
          accuracyMeters: assignment.latestLocation.accuracyMeters,
          capturedAt: serializeUtcDate(assignment.latestLocation.capturedAt),
          acceptedAt: serializeUtcDate(assignment.latestLocation.acceptedAt),
          sequence: assignment.latestLocation.sequence,
        }
      : null;

  const latestTimestampMs = Math.max(
    order.updatedAt.getTime(),
    assignment?.updatedAt?.getTime() ?? 0,
    assignment?.latestLocation?.acceptedAt?.getTime() ?? 0,
  );

  return TrackingDtoSchema.parse({
    orderId: order._id.toHexString(),
    orderNumber: order.orderNumber,
    assignmentId: assignment ? assignment._id.toHexString() : null,
    orderStatus: order.orderStatus,
    orderVersion: order.version,
    connectionState,
    latestLocation,
    destination: {
      type: order.deliveryLocation.type,
      coordinates: [order.deliveryLocation.coordinates[0], order.deliveryLocation.coordinates[1]],
    },
    stale: connectionState === 'stale',
    staleAfterSeconds,
    updatedAt: serializeUtcDate(new Date(latestTimestampMs)),
  });
}

export type { DeliveryAssignmentRecord };
