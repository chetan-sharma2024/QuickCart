import crypto from 'node:crypto';
import { Types } from 'mongoose';
import {
  CustomerOtpDtoSchema,
  IdempotencyKeySchema,
  ObjectIdSchema,
  OrderCommandResultDtoSchema,
  RegenerateOtpInputSchema,
  RegenerateOtpResultDtoSchema,
  VerifyDeliveryOtpInputSchema,
  computeDispatchCommandPayloadHash,
  type CustomerOtpDto,
  type OrderCommandResultDto,
  type RegenerateOtpResultDto,
} from '@quickcart/contracts';
import {
  appendAuditLog,
  appendOrderStatusHistory,
  completeDeliveryAssignmentAtomic,
  consumeDeliveryOtpAtomic,
  enqueueEventOutbox,
  findAuditLogByOperationKey,
  findDeliveryAssignmentByIdLean,
  findDeliveryOtpByAssignmentIdWithCiphertextLean,
  findDeliveryOtpByAssignmentIdWithVerifierLean,
  findOrderByIdLean,
  findPaymentAttemptByIdLean,
  findPaymentAttemptsByOrderId,
  findUserByIdLean,
  incrementDeliveryOtpFailedAttemptAtomic,
  isMongoDuplicateKeyError,
  markOrderDeliveredAtomic,
  releaseCourierTripLockAtomic,
  rotateDeliveryOtpAtomic,
  settleCodPaymentAttemptOnDeliveryAtomic,
  withTransaction,
  type PersistenceSession,
  type UserRecord,
} from '@quickcart/persistence';
import { createPersistentNotificationWithOutbox } from '../notifications/service.js';
import { toOrderCommandResultDto } from '../orders/dto.js';
import { toAssignmentSummaryDto } from './dto.js';
import { DispatchDomainError } from './errors.js';
import {
  assertOtpCryptoKeysConfigured,
  decryptDeliveryOtpCode,
  encryptAndProtectDeliveryOtp,
  generateSixDigitDeliveryOtp,
  verifyDeliveryOtpCode,
} from './otp-crypto.js';
import {
  DEFAULT_DELIVERY_OTP_MAX_REGENERATIONS,
  DEFAULT_DELIVERY_OTP_MAX_TOTAL_FAILED_ATTEMPTS,
  DEFAULT_DELIVERY_OTP_RESEND_COOLDOWN_SECONDS,
  DEFAULT_DELIVERY_OTP_TTL_MINUTES,
  evaluateDeliveryPaymentSettlementRule,
  evaluateOtpLifecyclePolicy,
} from './otp-rules.js';
import type { DispatchCommandContext, DispatchCommandHooks } from './service.js';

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
  message: string,
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): never {
  throw new DispatchDomainError({
    httpStatus: 400,
    code: 'VALIDATION_ERROR',
    message,
    details: issues.slice(0, 10).map((issue) => ({
      ...(issue.path.length > 0 ? { field: issue.path.map(String).join('.') } : {}),
      code: 'VALIDATION_ERROR',
      message: issue.message,
    })),
  });
}

async function assertActiveVerifiedCustomer(
  customerId: string,
  session?: PersistenceSession,
): Promise<UserRecord> {
  const parsed = ObjectIdSchema.safeParse(customerId);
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
      message: 'This customer account is suspended.',
    });
  }
  if (actor.role !== 'customer') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Only the owning customer may access or regenerate delivery verification OTPs.',
    });
  }
  if (actor.status !== 'Active') {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'ACCOUNT_NOT_ACTIVE',
      message: 'Customer account activation is required.',
    });
  }
  if (!actor.emailVerifiedAt || !actor.phoneVerifiedAt) {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'VERIFICATION_REQUIRED',
      message: 'Email and phone verification are required.',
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
      message: 'Active delivery partner access is required.',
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
      message: 'Email and phone verification are required before completing deliveries.',
    });
  }
  return actor;
}

function buildOtpOperationKey(
  commandSlug: string,
  targetId: Types.ObjectId,
  actorId: Types.ObjectId,
  idempotencyKey: string,
): string {
  return `dispatch-cmd:${commandSlug}:${targetId.toHexString()}:${shortDigest(`${actorId.toHexString()}:${idempotencyKey}`)}`;
}

// ---------------------------------------------------------------------------
// API-061 GET /api/orders/:id/otp
// ---------------------------------------------------------------------------

export async function getCustomerOrderOtpService(
  customerId: string,
  rawOrderId: string,
  ctx: DispatchCommandContext,
): Promise<{ result: CustomerOtpDto; serverTime: Date }> {
  const customer = await assertActiveVerifiedCustomer(customerId);

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order was not found.',
    });
  }

  const order = await findOrderByIdLean(parsedOrderId.data);
  if (!order || !order.customerId.equals(customer._id)) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order was not found.',
    });
  }

  if (order.orderStatus !== 'OutForDelivery' || !order.currentAssignmentId) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'OTP_NOT_AVAILABLE',
      message: `Delivery verification OTP is only available while an order is OutForDelivery (current status: "${order.orderStatus}").`,
    });
  }

  const assignment = await findDeliveryAssignmentByIdLean(order.currentAssignmentId);
  if (
    !assignment ||
    !assignment.orderId.equals(order._id) ||
    !assignment.isActive ||
    assignment.status !== 'Assigned' ||
    assignment.custodyStatus !== 'Held' ||
    !assignment.startedAt
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'OTP_NOT_AVAILABLE',
      message: 'No active out-for-delivery assignment is available for this order.',
    });
  }

  const otp = await findDeliveryOtpByAssignmentIdWithCiphertextLean(assignment._id);
  if (
    !otp ||
    !otp.orderId.equals(order._id) ||
    !otp.assignmentId.equals(assignment._id) ||
    !otp.customerId.equals(customer._id) ||
    otp.consumedAt !== null ||
    otp.invalidatedAt !== null
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'OTP_NOT_AVAILABLE',
      message: 'Active delivery verification OTP is unavailable for this assignment.',
    });
  }

  const now = ctx.now ?? new Date();
  const policy = {
    resendCooldownSeconds:
      ctx.otpResendCooldownSeconds ?? DEFAULT_DELIVERY_OTP_RESEND_COOLDOWN_SECONDS,
    maxTotalFailedAttempts:
      ctx.otpMaxTotalFailedAttempts ?? DEFAULT_DELIVERY_OTP_MAX_TOTAL_FAILED_ATTEMPTS,
    maxRegenerations: ctx.otpMaxRegenerations ?? DEFAULT_DELIVERY_OTP_MAX_REGENERATIONS,
  };
  const lifecycle = evaluateOtpLifecyclePolicy({ otp, policy, now });

  if (lifecycle.isExpired) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'OTP_EXPIRED',
      message: 'Delivery verification OTP has expired. Regenerate a new code if eligible.',
    });
  }

  if (lifecycle.isAttemptsLimited) {
    throw new DispatchDomainError({
      httpStatus: 429,
      code: 'OTP_ATTEMPTS_LIMITED',
      message: lifecycle.isTotalAttemptsExhausted
        ? 'Maximum failed OTP verification attempts for this delivery have been exhausted.'
        : 'Current OTP failed attempts reached the limit. Regenerate a new code to continue.',
    });
  }

  if (!otp.ciphertext || !otp.nonce || !otp.authTag) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'OTP_NOT_AVAILABLE',
      message: 'Delivery verification OTP payload is unavailable.',
    });
  }

  const code = decryptDeliveryOtpCode({
    ciphertext: otp.ciphertext,
    nonce: otp.nonce,
    authTag: otp.authTag,
    orderId: order._id.toHexString(),
    assignmentId: assignment._id.toHexString(),
    customerId: order.customerId.toHexString(),
    codeVersion: otp.codeVersion,
    storedEncryptionKeyId: otp.encryptionKeyId,
    otpEncryptionKey: ctx.otpEncryptionKey,
    activeEncryptionKeyId: ctx.otpEncryptionKeyId,
    previousOtpEncryptionKey: ctx.otpPreviousEncryptionKey,
    previousEncryptionKeyId: ctx.otpPreviousEncryptionKeyId,
  });

  const dto = CustomerOtpDtoSchema.parse({
    code,
    codeVersion: otp.codeVersion,
    expiresAt: otp.expiresAt.toISOString(),
    canRegenerate: lifecycle.canRegenerate,
    ...(lifecycle.cooldownRemainingSeconds > 0
      ? { retryAfterSeconds: lifecycle.cooldownRemainingSeconds }
      : {}),
  });

  return {
    result: dto,
    serverTime: now,
  };
}

// ---------------------------------------------------------------------------
// API-062 POST /api/orders/:id/otp/regenerate
// ---------------------------------------------------------------------------

async function tryReplayCustomerOtpRegenerate(params: {
  operationKey: string;
  requestHash: string;
  session?: PersistenceSession;
}): Promise<RegenerateOtpResultDto | null> {
  const existing = await findAuditLogByOperationKey(params.operationKey, params.session);
  if (!existing) {
    return null;
  }
  const after = existing.after ?? {};
  if (after.requestHash !== params.requestHash) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'This Idempotency-Key was already used with different request parameters.',
    });
  }
  const parsed = RegenerateOtpResultDtoSchema.safeParse(after.result);
  if (!parsed.success) {
    throw new DispatchDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Stored OTP regeneration replay payload is invalid.',
    });
  }
  return parsed.data;
}

export async function regenerateCustomerOrderOtpService(
  customerId: string,
  rawOrderId: string,
  rawInput: unknown,
  ctx: DispatchCommandContext,
  hooks?: DispatchCommandHooks,
): Promise<{ result: RegenerateOtpResultDto; replayed: boolean; serverTime: Date }> {
  const idempotencyKey = assertValidIdempotencyKey(ctx.idempotencyKey);
  const customer = await assertActiveVerifiedCustomer(customerId);

  const parsedOrderId = ObjectIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order was not found.',
    });
  }

  const parsedInput = RegenerateOtpInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues('OTP regeneration payload is invalid.', parsedInput.error.issues);
  }
  const input = parsedInput.data;

  const orderObjId = new Types.ObjectId(parsedOrderId.data);
  const requestHash = await computeDispatchCommandPayloadHash(
    'customer.otp_regenerate',
    orderObjId.toHexString(),
    {
      expectedVersion: input.expectedCodeVersion ?? 0,
      ...(input.expectedCodeVersion !== undefined
        ? { codeVersion: input.expectedCodeVersion }
        : {}),
    },
  );
  const operationKey = buildOtpOperationKey(
    'customer-otp-regenerate',
    orderObjId,
    customer._id,
    idempotencyKey,
  );

  const now = ctx.now ?? new Date();
  const preReplay = await tryReplayCustomerOtpRegenerate({
    operationKey,
    requestHash,
  });
  if (preReplay) {
    const order = await findOrderByIdLean(orderObjId);
    if (!order || !order.customerId.equals(customer._id)) {
      throw new DispatchDomainError({
        httpStatus: 404,
        code: 'NOT_FOUND',
        message: 'Order was not found.',
      });
    }
    return { result: preReplay, replayed: true, serverTime: now };
  }

  const otpTtlMinutes = ctx.otpTtlMinutes ?? DEFAULT_DELIVERY_OTP_TTL_MINUTES;
  const resendCooldownSeconds =
    ctx.otpResendCooldownSeconds ?? DEFAULT_DELIVERY_OTP_RESEND_COOLDOWN_SECONDS;
  const maxTotalFailedAttempts =
    ctx.otpMaxTotalFailedAttempts ?? DEFAULT_DELIVERY_OTP_MAX_TOTAL_FAILED_ATTEMPTS;
  const maxRegenerations = ctx.otpMaxRegenerations ?? DEFAULT_DELIVERY_OTP_MAX_REGENERATIONS;

  const txState: { output: { result: RegenerateOtpResultDto; replayed: boolean } | null } = {
    output: null,
  };

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayCustomerOtpRegenerate({
        operationKey,
        requestHash,
        session,
      });
      if (txReplay) {
        txState.output = { result: txReplay, replayed: true };
        return;
      }

      await assertActiveVerifiedCustomer(customerId, session);
      const txOrder = await findOrderByIdLean(orderObjId, session);
      if (!txOrder || !txOrder.customerId.equals(customer._id)) {
        throw new DispatchDomainError({
          httpStatus: 404,
          code: 'NOT_FOUND',
          message: 'Order was not found.',
        });
      }

      if (txOrder.orderStatus !== 'OutForDelivery' || !txOrder.currentAssignmentId) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_NOT_AVAILABLE',
          message: `Delivery verification OTP cannot be regenerated when order status is "${txOrder.orderStatus}".`,
        });
      }

      const txAssignment = await findDeliveryAssignmentByIdLean(
        txOrder.currentAssignmentId,
        session,
      );
      if (
        !txAssignment ||
        !txAssignment.orderId.equals(txOrder._id) ||
        !txAssignment.isActive ||
        txAssignment.status !== 'Assigned' ||
        txAssignment.custodyStatus !== 'Held' ||
        !txAssignment.startedAt
      ) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_NOT_AVAILABLE',
          message: 'No active out-for-delivery assignment is available for OTP regeneration.',
        });
      }

      const txOtp = await findDeliveryOtpByAssignmentIdWithVerifierLean(txAssignment._id, session);
      if (
        !txOtp ||
        !txOtp.orderId.equals(txOrder._id) ||
        !txOtp.assignmentId.equals(txAssignment._id) ||
        !txOtp.customerId.equals(customer._id) ||
        txOtp.consumedAt !== null ||
        txOtp.invalidatedAt !== null
      ) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_NOT_AVAILABLE',
          message: 'Active delivery verification OTP is unavailable.',
        });
      }

      if (
        input.expectedCodeVersion !== undefined &&
        txOtp.codeVersion !== input.expectedCodeVersion
      ) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_ROTATED',
          currentVersion: txOtp.codeVersion,
          message: `Delivery OTP has already been rotated to version ${txOtp.codeVersion}. Refresh before regenerating.`,
        });
      }

      const lifecycle = evaluateOtpLifecyclePolicy({
        otp: txOtp,
        policy: {
          resendCooldownSeconds,
          maxTotalFailedAttempts,
          maxRegenerations,
        },
        now,
      });

      if (lifecycle.isTotalAttemptsExhausted) {
        throw new DispatchDomainError({
          httpStatus: 429,
          code: 'OTP_ATTEMPTS_LIMITED',
          message: 'Aggregate OTP failed-attempt limit reached for this delivery assignment.',
        });
      }

      if (lifecycle.isRegenerationsExhausted) {
        throw new DispatchDomainError({
          httpStatus: 429,
          code: 'OTP_ATTEMPTS_LIMITED',
          message: 'Maximum OTP regeneration limit reached for this delivery assignment.',
        });
      }

      if (lifecycle.cooldownRemainingSeconds > 0) {
        throw new DispatchDomainError({
          httpStatus: 429,
          code: 'OTP_COOLDOWN',
          retryAfterSeconds: lifecycle.cooldownRemainingSeconds,
          message: `Please wait ${lifecycle.cooldownRemainingSeconds}s before regenerating the delivery OTP.`,
        });
      }

      const otpKeys = assertOtpCryptoKeysConfigured({
        otpEncryptionKey: ctx.otpEncryptionKey,
        otpHmacKey: ctx.otpHmacKey,
      });
      const nextCodeVersion = txOtp.codeVersion + 1;
      const newOtpCode = generateSixDigitDeliveryOtp();
      const protectedOtp = encryptAndProtectDeliveryOtp({
        code: newOtpCode,
        orderId: txOrder._id.toHexString(),
        assignmentId: txAssignment._id.toHexString(),
        customerId: txOrder.customerId.toHexString(),
        otpEncryptionKey: otpKeys.otpEncryptionKey,
        otpHmacKey: otpKeys.otpHmacKey,
        ...(ctx.otpEncryptionKeyId ? { encryptionKeyId: ctx.otpEncryptionKeyId } : {}),
        ...(ctx.otpHmacKeyId ? { verifierKeyId: ctx.otpHmacKeyId } : {}),
        codeVersion: nextCodeVersion,
      });

      const nextExpiresAt = new Date(now.getTime() + otpTtlMinutes * 60_000);
      const rotatedOtp = await rotateDeliveryOtpAtomic({
        otpId: txOtp._id,
        orderId: txOrder._id,
        assignmentId: txAssignment._id,
        expectedCodeVersion: txOtp.codeVersion,
        expectedOtpVersion: txOtp.version,
        nextCodeVersion,
        ciphertext: protectedOtp.ciphertext,
        nonce: protectedOtp.nonce,
        authTag: protectedOtp.authTag,
        verifier: protectedOtp.verifier,
        encryptionKeyId: protectedOtp.encryptionKeyId,
        verifierKeyId: protectedOtp.verifierKeyId,
        now,
        expiresAt: nextExpiresAt,
        maxTotalFailedAttempts,
        maxRegenerations,
        session,
      });

      if (!rotatedOtp) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_ROTATED',
          message:
            'Delivery OTP state changed concurrently during regeneration. Refresh and retry.',
        });
      }

      const result = RegenerateOtpResultDtoSchema.parse({
        codeVersion: rotatedOtp.codeVersion,
        expiresAt: rotatedOtp.expiresAt.toISOString(),
        retryAfterSeconds: resendCooldownSeconds,
      });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: customer._id.toHexString(),
          action: 'delivery_otp.regenerated',
          entityType: 'Order',
          entityId: txOrder._id.toHexString(),
          before: {
            assignmentId: txAssignment._id.toHexString(),
            previousCodeVersion: txOtp.codeVersion,
            regenerationCount: txOtp.regenerationCount,
          },
          after: {
            requestHash,
            result,
            assignmentId: txAssignment._id.toHexString(),
            nextCodeVersion: rotatedOtp.codeVersion,
            regenerationCount: rotatedOtp.regenerationCount,
            regeneratedAt: now.toISOString(),
          },
          reason: `Customer regenerated delivery OTP to codeVersion ${rotatedOtp.codeVersion}`,
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await hooks?.beforeTransactionCommit?.();
      txState.output = { result, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const raced = await tryReplayCustomerOtpRegenerate({
        operationKey,
        requestHash,
      });
      if (raced) {
        return { result: raced, replayed: true, serverTime: now };
      }
    }
    throw error;
  }

  if (!txState.output) {
    throw new Error('OTP regeneration completed without output.');
  }

  return {
    result: txState.output.result,
    replayed: txState.output.replayed,
    serverTime: now,
  };
}

// ---------------------------------------------------------------------------
// API-059 POST /api/delivery/assignments/:id/verify-otp
// ---------------------------------------------------------------------------

async function tryReplayVerifyOtpSuccess(params: {
  operationKey: string;
  requestHash: string;
  courierId: Types.ObjectId;
  assignmentId: Types.ObjectId;
  session?: PersistenceSession;
}): Promise<OrderCommandResultDto | null> {
  const existing = await findAuditLogByOperationKey(params.operationKey, params.session);
  if (!existing) {
    return null;
  }
  const after = existing.after ?? {};
  if (after.requestHash !== params.requestHash) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'This Idempotency-Key was already used with different verification parameters.',
    });
  }
  const assignment = await findDeliveryAssignmentByIdLean(params.assignmentId, params.session);
  if (!assignment || !assignment.assignedTo?.equals(params.courierId)) {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'You are not authorized to replay this completion command.',
    });
  }
  const parsed = OrderCommandResultDtoSchema.safeParse(after.result);
  if (!parsed.success) {
    throw new DispatchDomainError({
      httpStatus: 500,
      code: 'INTERNAL_ERROR',
      message: 'Stored OTP completion replay payload is invalid.',
    });
  }
  return parsed.data;
}

async function checkPriorFailedVerifyOtpReplay(params: {
  failOperationKey: string;
  requestHash: string;
}): Promise<void> {
  const existing = await findAuditLogByOperationKey(params.failOperationKey);
  if (!existing) {
    return;
  }
  const after = existing.after ?? {};
  if (after.requestHash !== params.requestHash) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'This Idempotency-Key was already used for a different verification request.',
    });
  }
  const errorCode =
    after.errorCode === 'OTP_ATTEMPTS_LIMITED' ? 'OTP_ATTEMPTS_LIMITED' : 'OTP_INVALID';
  const httpStatus = errorCode === 'OTP_ATTEMPTS_LIMITED' ? 429 : 400;
  const message =
    typeof after.errorMessage === 'string' && after.errorMessage.trim().length > 0
      ? after.errorMessage
      : 'Submitted delivery verification code is incorrect.';
  throw new DispatchDomainError({
    httpStatus,
    code: errorCode,
    message,
  });
}

export async function verifyDeliveryOtpAndCompleteService(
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

  const parsedInput = VerifyDeliveryOtpInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throwValidationIssues(
      'Delivery OTP verification payload is invalid.',
      parsedInput.error.issues,
    );
  }
  const input = parsedInput.data;

  const assignmentObjId = new Types.ObjectId(parsedAssignmentId.data);

  // CRITICAL: Do NOT include plaintext OTP or brute-forceable OTP digest in requestHash / replay store!
  const requestHash = await computeDispatchCommandPayloadHash(
    'courier.verify_otp',
    assignmentObjId.toHexString(),
    {
      expectedVersion: input.expectedVersion,
      ...(input.codeVersion !== undefined ? { codeVersion: input.codeVersion } : {}),
      ...(input.codCollected !== undefined ? { codCollected: input.codCollected } : {}),
      ...(input.collectedAmountMinor !== undefined
        ? { collectedAmountMinor: input.collectedAmountMinor }
        : {}),
    },
  );
  const operationKey = buildOtpOperationKey(
    'courier-verify-otp',
    assignmentObjId,
    courier._id,
    idempotencyKey,
  );
  const failOperationKey = buildOtpOperationKey(
    'courier-verify-otp-fail',
    assignmentObjId,
    courier._id,
    idempotencyKey,
  );

  // Check replay BEFORE checking active courier trip lock (Part I Scenario 2: lost response recovery).
  const preReplay = await tryReplayVerifyOtpSuccess({
    operationKey,
    requestHash,
    courierId: courier._id,
    assignmentId: assignmentObjId,
  });
  if (preReplay) {
    return { result: preReplay, replayed: true };
  }

  await checkPriorFailedVerifyOtpReplay({
    failOperationKey,
    requestHash,
  });

  const now = ctx.now ?? new Date();
  const maxTotalFailedAttempts =
    ctx.otpMaxTotalFailedAttempts ?? DEFAULT_DELIVERY_OTP_MAX_TOTAL_FAILED_ATTEMPTS;
  const maxRegenerations = ctx.otpMaxRegenerations ?? DEFAULT_DELIVERY_OTP_MAX_REGENERATIONS;
  const resendCooldownSeconds =
    ctx.otpResendCooldownSeconds ?? DEFAULT_DELIVERY_OTP_RESEND_COOLDOWN_SECONDS;

  const preAssignment = await findDeliveryAssignmentByIdLean(assignmentObjId);
  if (!preAssignment) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found.',
    });
  }

  const preOrder = await findOrderByIdLean(preAssignment.orderId);
  if (!preOrder) {
    throw new DispatchDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order for this delivery assignment was not found.',
    });
  }

  if (
    !preAssignment.orderId.equals(preOrder._id) ||
    !preOrder.currentAssignmentId?.equals(preAssignment._id)
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This delivery assignment is no longer attached to the order.',
    });
  }

  if (
    !preAssignment.assignedTo?.equals(courier._id) ||
    !preOrder.deliveryPartnerId?.equals(courier._id)
  ) {
    throw new DispatchDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'You are not the courier assigned to this delivery.',
    });
  }

  if (
    !courier.activeOrderId?.equals(preOrder._id) ||
    !courier.activeAssignmentId?.equals(preAssignment._id)
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'INVALID_TRANSITION',
      message: 'This delivery assignment is not the active trip locked to your courier account.',
    });
  }

  if (preAssignment.status === 'Cancelled' || !preAssignment.isActive) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'ASSIGNMENT_REVOKED',
      message: 'This delivery assignment is no longer active.',
    });
  }

  if (
    preOrder.orderStatus !== 'OutForDelivery' ||
    preAssignment.status !== 'Assigned' ||
    preAssignment.custodyStatus !== 'Held' ||
    !preAssignment.pickedUpAt ||
    !preAssignment.startedAt
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'INVALID_TRANSITION',
      message: `OTP delivery completion requires an active OutForDelivery trip (current orderStatus="${preOrder.orderStatus}").`,
    });
  }

  if (preAssignment.version !== input.expectedVersion) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'VERSION_CONFLICT',
      currentVersion: preAssignment.version,
      message: `DeliveryAssignment version mismatch (expected ${input.expectedVersion}, current is ${preAssignment.version}). Refresh before retrying.`,
    });
  }

  const preOtp = await findDeliveryOtpByAssignmentIdWithVerifierLean(preAssignment._id);
  if (
    !preOtp ||
    !preOtp.orderId.equals(preOrder._id) ||
    !preOtp.assignmentId.equals(preAssignment._id) ||
    preOtp.consumedAt !== null ||
    preOtp.invalidatedAt !== null ||
    !preOtp.verifier
  ) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'OTP_NOT_AVAILABLE',
      message: 'No active unconsumed delivery verification OTP exists for this assignment.',
    });
  }

  if (input.codeVersion !== undefined && preOtp.codeVersion !== input.codeVersion) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'OTP_ROTATED',
      currentVersion: preOtp.codeVersion,
      message: `Delivery OTP has rotated to codeVersion ${preOtp.codeVersion}. Ask the customer for the latest code.`,
    });
  }

  const preLifecycle = evaluateOtpLifecyclePolicy({
    otp: preOtp,
    policy: {
      resendCooldownSeconds,
      maxTotalFailedAttempts,
      maxRegenerations,
    },
    now,
  });

  if (preLifecycle.isExpired) {
    throw new DispatchDomainError({
      httpStatus: 409,
      code: 'OTP_EXPIRED',
      message: 'Delivery verification OTP has expired. Ask the customer to regenerate a new OTP.',
    });
  }

  if (preLifecycle.isAttemptsLimited) {
    throw new DispatchDomainError({
      httpStatus: 429,
      code: 'OTP_ATTEMPTS_LIMITED',
      message: preLifecycle.isTotalAttemptsExhausted
        ? 'Maximum total failed OTP verification attempts for this delivery have been exhausted.'
        : 'Maximum failed attempts reached for the current OTP code. Ask the customer to regenerate a new OTP.',
    });
  }

  // Cryptographic HMAC check using version/keyId-aware keyring (fails closed 503 if key unavailable).
  const isCodeValid = verifyDeliveryOtpCode({
    candidateCode: input.code,
    orderId: preOrder._id.toHexString(),
    assignmentId: preAssignment._id.toHexString(),
    codeVersion: preOtp.codeVersion,
    expectedVerifier: preOtp.verifier,
    storedVerifierKeyId: preOtp.verifierKeyId,
    otpHmacKey: ctx.otpHmacKey,
    activeVerifierKeyId: ctx.otpHmacKeyId,
    previousOtpHmacKey: ctx.otpPreviousHmacKey,
    previousVerifierKeyId: ctx.otpPreviousHmacKeyId,
  });

  if (!isCodeValid) {
    // CRITICAL (Part F): Persist atomic failed-attempt increment OUTSIDE any rolled-back TX.
    const incremented = await incrementDeliveryOtpFailedAttemptAtomic({
      otpId: preOtp._id,
      orderId: preOrder._id,
      assignmentId: preAssignment._id,
      codeVersion: preOtp.codeVersion,
      maxAttempts: preOtp.maxAttempts,
      maxTotalFailedAttempts,
    });

    if (!incremented) {
      const latestOtp = await findDeliveryOtpByAssignmentIdWithVerifierLean(preAssignment._id);
      if (latestOtp && latestOtp.codeVersion !== preOtp.codeVersion) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_ROTATED',
          currentVersion: latestOtp.codeVersion,
          message: `Delivery OTP rotated to codeVersion ${latestOtp.codeVersion}. Ask the customer for the new code.`,
        });
      }
      if (!latestOtp || latestOtp.consumedAt !== null || latestOtp.invalidatedAt !== null) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_NOT_AVAILABLE',
          message: 'Delivery verification OTP is no longer active.',
        });
      }
      throw new DispatchDomainError({
        httpStatus: 429,
        code: 'OTP_ATTEMPTS_LIMITED',
        message: 'Maximum failed OTP verification attempts reached for this delivery code.',
      });
    }

    const postFailLifecycle = evaluateOtpLifecyclePolicy({
      otp: incremented,
      policy: {
        resendCooldownSeconds,
        maxTotalFailedAttempts,
        maxRegenerations,
      },
      now,
    });

    const reachedLimit = postFailLifecycle.isAttemptsLimited;
    const errorCode = reachedLimit ? 'OTP_ATTEMPTS_LIMITED' : 'OTP_INVALID';
    const httpStatus = reachedLimit ? 429 : 400;
    const errorMessage = reachedLimit
      ? 'Maximum failed verification attempts reached. Ask the customer to regenerate a new OTP.'
      : `Incorrect delivery verification code. ${postFailLifecycle.remainingAttempts} attempt(s) remaining for this code.`;

    try {
      await appendAuditLog({
        actorType: 'User',
        actorId: courier._id.toHexString(),
        action: 'delivery_otp.verification_failed',
        entityType: 'DeliveryAssignment',
        entityId: preAssignment._id.toHexString(),
        before: {
          codeVersion: preOtp.codeVersion,
          failedAttempts: preOtp.failedAttempts,
          totalFailedAttempts: preOtp.totalFailedAttempts,
        },
        after: {
          requestHash,
          errorCode,
          errorMessage,
          codeVersion: incremented.codeVersion,
          failedAttempts: incremented.failedAttempts,
          totalFailedAttempts: incremented.totalFailedAttempts,
          remainingAttempts: postFailLifecycle.remainingAttempts,
        },
        reason: `Courier submitted incorrect delivery OTP (attempt ${incremented.failedAttempts}/${incremented.maxAttempts})`,
        correlationId: ctx.correlationId,
        operationKey: failOperationKey,
        occurredAt: now,
      });
    } catch {
      // Best-effort replay guard audit entry; do not mask the domain error.
    }

    throw new DispatchDomainError({
      httpStatus,
      code: errorCode,
      message: errorMessage,
    });
  }

  // Code matched! Check COD collection / Prepaid settlement BEFORE entering completion TX
  // so missing COD confirmation returns 400 COD_CONFIRMATION_REQUIRED without consuming OTP or counting failedAttempts.
  const paymentRule = evaluateDeliveryPaymentSettlementRule({
    paymentMethod: preOrder.paymentMethod,
    paymentStatus: preOrder.paymentStatus,
    orderTotalMinor: preOrder.pricing.totalMinor,
    codCollected: input.codCollected,
    collectedAmountMinor: input.collectedAmountMinor,
  });
  if (!paymentRule.valid) {
    throw new DispatchDomainError({
      httpStatus: paymentRule.httpStatus,
      code: paymentRule.code,
      message: paymentRule.message,
      ...(paymentRule.code === 'COD_CONFIRMATION_REQUIRED'
        ? {
            details: [
              {
                field: 'collectedAmountMinor',
                code: 'COD_CONFIRMATION_REQUIRED',
                message: `Collect exact cash amount of ${preOrder.pricing.totalMinor} paise and confirm collection.`,
              },
            ],
          }
        : {}),
    });
  }

  const verifiedCodeVersion = preOtp.codeVersion;
  let output: { result: OrderCommandResultDto; replayed: boolean } | null = null;

  try {
    await withTransaction(async (session) => {
      const txReplay = await tryReplayVerifyOtpSuccess({
        operationKey,
        requestHash,
        courierId: courier._id,
        assignmentId: assignmentObjId,
        session,
      });
      if (txReplay) {
        output = { result: txReplay, replayed: true };
        return;
      }

      const [txCourier, txAssignment] = await Promise.all([
        assertActiveVerifiedCourier(courierId, session),
        findDeliveryAssignmentByIdLean(assignmentObjId, session),
      ]);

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
          message: 'Order for this delivery assignment was not found.',
        });
      }

      if (
        !txAssignment.orderId.equals(txOrder._id) ||
        !txOrder.currentAssignmentId?.equals(txAssignment._id)
      ) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'ASSIGNMENT_REVOKED',
          message: 'This delivery assignment is no longer active for this order.',
        });
      }

      if (
        !txAssignment.assignedTo?.equals(txCourier._id) ||
        !txOrder.deliveryPartnerId?.equals(txCourier._id)
      ) {
        throw new DispatchDomainError({
          httpStatus: 403,
          code: 'FORBIDDEN',
          message: 'You are not the courier assigned to this delivery.',
        });
      }

      if (
        !txCourier.activeOrderId?.equals(txOrder._id) ||
        !txCourier.activeAssignmentId?.equals(txAssignment._id)
      ) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'INVALID_TRANSITION',
          message: 'Courier active trip lock no longer matches this assignment.',
        });
      }

      if (
        txOrder.orderStatus !== 'OutForDelivery' ||
        txAssignment.status !== 'Assigned' ||
        !txAssignment.isActive
      ) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'INVALID_TRANSITION',
          message: `Delivery cannot be completed from orderStatus="${txOrder.orderStatus}".`,
        });
      }

      if (txAssignment.version !== input.expectedVersion) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          currentVersion: txAssignment.version,
          message: `DeliveryAssignment version mismatch (expected ${input.expectedVersion}, current is ${txAssignment.version}).`,
        });
      }

      const txOtp = await findDeliveryOtpByAssignmentIdWithVerifierLean(txAssignment._id, session);
      if (!txOtp || txOtp.consumedAt !== null || txOtp.invalidatedAt !== null || !txOtp.verifier) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_NOT_AVAILABLE',
          message: 'Delivery verification OTP is no longer active.',
        });
      }

      if (txOtp.codeVersion !== verifiedCodeVersion) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_ROTATED',
          currentVersion: txOtp.codeVersion,
          message: `Delivery OTP was rotated concurrently to codeVersion ${txOtp.codeVersion}. Verify using the latest code.`,
        });
      }

      // Re-verify inside TX to prevent any race between concurrent rotation and verification.
      const txValid = verifyDeliveryOtpCode({
        candidateCode: input.code,
        orderId: txOrder._id.toHexString(),
        assignmentId: txAssignment._id.toHexString(),
        codeVersion: txOtp.codeVersion,
        expectedVerifier: txOtp.verifier,
        storedVerifierKeyId: txOtp.verifierKeyId,
        otpHmacKey: ctx.otpHmacKey,
        activeVerifierKeyId: ctx.otpHmacKeyId,
        previousOtpHmacKey: ctx.otpPreviousHmacKey,
        previousVerifierKeyId: ctx.otpPreviousHmacKeyId,
      });
      if (!txValid) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_ROTATED',
          currentVersion: txOtp.codeVersion,
          message: 'Delivery OTP changed concurrently during verification.',
        });
      }

      const txPaymentRule = evaluateDeliveryPaymentSettlementRule({
        paymentMethod: txOrder.paymentMethod,
        paymentStatus: txOrder.paymentStatus,
        orderTotalMinor: txOrder.pricing.totalMinor,
        codCollected: input.codCollected,
        collectedAmountMinor: input.collectedAmountMinor,
      });
      if (!txPaymentRule.valid) {
        throw new DispatchDomainError({
          httpStatus: txPaymentRule.httpStatus,
          code: txPaymentRule.code,
          message: txPaymentRule.message,
        });
      }

      // H1. Consume the DeliveryOtp atomically and unset encrypted/HMAC secrets while retaining metadata.
      const consumedOtp = await consumeDeliveryOtpAtomic({
        otpId: txOtp._id,
        orderId: txOrder._id,
        assignmentId: txAssignment._id,
        codeVersion: txOtp.codeVersion,
        expectedOtpVersion: txOtp.version,
        maxAttempts: txOtp.maxAttempts,
        maxTotalFailedAttempts,
        now,
        session,
      });
      if (!consumedOtp) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'OTP_EXPIRED',
          message:
            'Delivery OTP could not be consumed because it expired, rotated, or reached limits concurrently.',
        });
      }

      // H4. Settle COD payment attempt created during Stage 07 (or validate existing Stripe Paid state).
      let codPrimaryAttemptId: Types.ObjectId | undefined;
      if (txOrder.paymentMethod === 'cod') {
        const directAttempt = txOrder.paymentAttemptId
          ? await findPaymentAttemptByIdLean(txOrder.paymentAttemptId, session)
          : null;
        const candidateCodAttempt =
          directAttempt && directAttempt.method === 'cod'
            ? directAttempt
            : ((await findPaymentAttemptsByOrderId(txOrder._id, session)).find(
                (attempt) => attempt.method === 'cod',
              ) ?? null);

        if (!candidateCodAttempt) {
          throw new DispatchDomainError({
            httpStatus: 409,
            code: 'INVALID_TRANSITION',
            message:
              'Required Stage 07 COD payment obligation attempt was not found for this order.',
          });
        }

        if (candidateCodAttempt.status === 'Paid') {
          codPrimaryAttemptId = candidateCodAttempt._id;
        } else {
          const settledCodAttempt = await settleCodPaymentAttemptOnDeliveryAtomic({
            paymentAttemptId: candidateCodAttempt._id,
            orderId: txOrder._id,
            settledAmountMinor: txOrder.pricing.totalMinor,
            courierId: txCourier._id,
            now,
            session,
          });
          if (!settledCodAttempt) {
            throw new DispatchDomainError({
              httpStatus: 409,
              code: 'VERSION_CONFLICT',
              message: 'COD payment attempt changed concurrently during delivery completion.',
            });
          }
          codPrimaryAttemptId = settledCodAttempt._id;
        }
      }

      // H3 & H5. Complete DeliveryAssignment cleanly preserving payoutMinor & payout currency.
      const completedAssignment = await completeDeliveryAssignmentAtomic({
        assignmentId: txAssignment._id,
        orderId: txOrder._id,
        courierId: txCourier._id,
        expectedVersion: input.expectedVersion,
        now,
        session,
      });
      if (!completedAssignment) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Delivery assignment changed concurrently during completion.',
        });
      }

      // H2. Transition Order OutForDelivery -> Delivered (updating COD payment summary if COD).
      const deliveredOrder = await markOrderDeliveredAtomic({
        orderId: txOrder._id,
        assignmentId: completedAssignment._id,
        courierId: txCourier._id,
        ...(codPrimaryAttemptId ? { codPrimaryAttemptId } : {}),
        now,
        session,
      });
      if (!deliveredOrder) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Order changed concurrently while marking delivered.',
        });
      }

      // H6. Release courier trip lock preserving existing availability preference.
      const unlockedCourier = await releaseCourierTripLockAtomic({
        courierId: txCourier._id,
        orderId: txOrder._id,
        assignmentId: completedAssignment._id,
        session,
      });
      if (!unlockedCourier) {
        throw new DispatchDomainError({
          httpStatus: 409,
          code: 'VERSION_CONFLICT',
          message: 'Courier trip lock changed concurrently during completion.',
        });
      }

      // H7. Append OrderStatusHistory, redacted AuditLog, durable customer Notification, and EventOutbox.
      await appendOrderStatusHistory(
        {
          orderId: deliveredOrder._id,
          fromStatus: 'OutForDelivery',
          toStatus: 'Delivered',
          actorType: 'User',
          actorId: txCourier._id,
          reason:
            txOrder.paymentMethod === 'cod'
              ? `Delivery verified via OTP and full COD cash collected (${txOrder.pricing.totalMinor} paise)`
              : 'Delivery verified via OTP',
          assignmentId: completedAssignment._id,
          orderVersion: deliveredOrder.version,
          operationKey: `order-hist:deliver:${completedAssignment._id.toHexString()}:v${deliveredOrder.version}`,
          occurredAt: now,
        },
        session,
      );

      const commandResult = toOrderCommandResultDto({
        order: deliveredOrder,
        assignment: toAssignmentSummaryDto(completedAssignment, txCourier.name),
      });

      await appendAuditLog(
        {
          actorType: 'User',
          actorId: txCourier._id.toHexString(),
          action: 'order.delivered',
          entityType: 'DeliveryAssignment',
          entityId: completedAssignment._id.toHexString(),
          before: {
            orderStatus: txOrder.orderStatus,
            paymentStatus: txOrder.paymentStatus,
            orderVersion: txOrder.version,
            assignmentStatus: txAssignment.status,
            assignmentVersion: txAssignment.version,
          },
          after: {
            requestHash,
            result: commandResult,
            orderId: deliveredOrder._id.toHexString(),
            orderStatus: deliveredOrder.orderStatus,
            paymentStatus: deliveredOrder.paymentStatus,
            codeVersion: consumedOtp.codeVersion,
            payoutMinor: completedAssignment.payoutMinor,
            deliveredAt: now.toISOString(),
            ...(txOrder.paymentMethod === 'cod'
              ? { codCollected: true, settledAmountMinor: txOrder.pricing.totalMinor }
              : {}),
          },
          reason: `Courier ${txCourier.name} completed delivery for ${deliveredOrder.orderNumber}`,
          correlationId: ctx.correlationId,
          operationKey,
          occurredAt: now,
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: deliveredOrder.customerId,
          type: 'orders.delivered',
          title: `Order ${deliveredOrder.orderNumber} delivered`,
          body: 'Your order has been handed over and marked delivered.',
          resourceType: 'Order',
          resourceId: deliveredOrder._id,
          eventId: `order-delivered:${completedAssignment._id.toHexString()}`,
        },
        session,
      );

      await createPersistentNotificationWithOutbox(
        {
          userId: txCourier._id,
          type: 'dispatch.delivery_completed',
          title: `Delivery completed for ${deliveredOrder.orderNumber}`,
          body: `Delivery for order ${deliveredOrder.orderNumber} is complete and your earnings were recorded.`,
          resourceType: 'DeliveryAssignment',
          resourceId: completedAssignment._id,
          eventId: `delivery-completed:${completedAssignment._id.toHexString()}`,
        },
        session,
      );

      await enqueueEventOutbox(
        {
          eventId: `order-delivered:${deliveredOrder._id.toHexString()}:v${deliveredOrder.version}`,
          eventType: 'orders.delivered',
          aggregateType: 'Order',
          aggregateId: deliveredOrder._id.toHexString(),
          aggregateVersion: deliveredOrder.version,
          audience: {
            kind: 'assignment',
            assignmentId: completedAssignment._id.toHexString(),
            userIds: [deliveredOrder.customerId.toHexString(), txCourier._id.toHexString()],
          },
          payload: {
            orderId: deliveredOrder._id.toHexString(),
            orderNumber: deliveredOrder.orderNumber,
            orderStatus: deliveredOrder.orderStatus,
            paymentStatus: deliveredOrder.paymentStatus,
            assignmentId: completedAssignment._id.toHexString(),
            formerCourierId: txCourier._id.toHexString(),
            deliveredAt: now.toISOString(),
            updatedAt: now.toISOString(),
            version: deliveredOrder.version,
          },
        },
        session,
      );

      await hooks?.beforeTransactionCommit?.();
      output = { result: commandResult, replayed: false };
    });
  } catch (error: unknown) {
    if (isMongoDuplicateKeyError(error)) {
      const racedReplay = await tryReplayVerifyOtpSuccess({
        operationKey,
        requestHash,
        courierId: courier._id,
        assignmentId: assignmentObjId,
      });
      if (racedReplay) {
        return { result: racedReplay, replayed: true };
      }
    }
    throw error;
  }

  if (!output) {
    throw new Error('OTP verification completed without output.');
  }
  return output;
}
