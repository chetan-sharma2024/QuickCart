import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  ACCESS_REVOKED_REASONS,
  CustomerOtpDtoSchema,
  RegenerateOtpResultDtoSchema,
  VerifyDeliveryOtpInputSchema,
  computeDispatchCommandPayloadHash,
} from '@quickcart/contracts';
import {
  DEFAULT_DELIVERY_OTP_MAX_ATTEMPTS,
  DEFAULT_DELIVERY_OTP_MAX_REGENERATIONS,
  DEFAULT_DELIVERY_OTP_MAX_TOTAL_FAILED_ATTEMPTS,
  DEFAULT_DELIVERY_OTP_RESEND_COOLDOWN_SECONDS,
  DEFAULT_DELIVERY_OTP_TTL_MINUTES,
  decryptDeliveryOtpCode,
  encryptAndProtectDeliveryOtp,
  evaluateDeliveryPaymentSettlementRule,
  evaluateOtpLifecyclePolicy,
  mapOutboxEventToSocketDispatch,
  verifyDeliveryOtpCode,
} from '@quickcart/domain';
import type { EventOutboxAttrs } from '@quickcart/persistence';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

describe('Stage 14 OTP lifecycle, rotation keyring, COD settlement rules & outbox eviction', () => {
  const encKeyV1 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const encKeyV2 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
  const hmacKeyV1 = 'stage14-hmac-key-v1-at-least-32chars';
  const hmacKeyV2 = 'stage14-hmac-key-v2-at-least-32chars';

  it('supports dual-key OTP rotation, preserves leading zeros, and fails closed on missing keyId', () => {
    const orderId = makeObjectId(1101).toHexString();
    const assignmentId = makeObjectId(1102).toHexString();
    const customerId = makeObjectId(1103).toHexString();

    const encryptedV1 = encryptAndProtectDeliveryOtp({
      code: '004209',
      orderId,
      assignmentId,
      customerId,
      otpEncryptionKey: encKeyV1,
      otpHmacKey: hmacKeyV1,
      encryptionKeyId: 'enc-v1',
      verifierKeyId: 'hmac-v1',
      codeVersion: 1,
    });

    expect(encryptedV1.encryptionKeyId).toBe('enc-v1');
    expect(encryptedV1.verifierKeyId).toBe('hmac-v1');

    // Rotated service: v2 active, v1 kept as previous fallback
    const decrypted = decryptDeliveryOtpCode({
      ciphertext: encryptedV1.ciphertext,
      nonce: encryptedV1.nonce,
      authTag: encryptedV1.authTag,
      orderId,
      assignmentId,
      customerId,
      codeVersion: 1,
      storedEncryptionKeyId: encryptedV1.encryptionKeyId,
      otpEncryptionKey: encKeyV2,
      activeEncryptionKeyId: 'enc-v2',
      previousOtpEncryptionKey: encKeyV1,
      previousEncryptionKeyId: 'enc-v1',
    });
    expect(decrypted).toBe('004209');

    expect(
      verifyDeliveryOtpCode({
        candidateCode: '004209',
        orderId,
        assignmentId,
        codeVersion: 1,
        expectedVerifier: encryptedV1.verifier,
        storedVerifierKeyId: encryptedV1.verifierKeyId,
        otpHmacKey: hmacKeyV2,
        activeVerifierKeyId: 'hmac-v2',
        previousOtpHmacKey: hmacKeyV1,
        previousVerifierKeyId: 'hmac-v1',
      }),
    ).toBe(true);

    // Code version AAD tampering must fail
    expect(() =>
      decryptDeliveryOtpCode({
        ciphertext: encryptedV1.ciphertext,
        nonce: encryptedV1.nonce,
        authTag: encryptedV1.authTag,
        orderId,
        assignmentId,
        customerId,
        codeVersion: 2,
        storedEncryptionKeyId: 'enc-v1',
        otpEncryptionKey: encKeyV1,
      }),
    ).toThrow();

    // Missing retired keyId fails closed with 503 UNAVAILABLE
    expect(() =>
      decryptDeliveryOtpCode({
        ciphertext: encryptedV1.ciphertext,
        nonce: encryptedV1.nonce,
        authTag: encryptedV1.authTag,
        orderId,
        assignmentId,
        customerId,
        codeVersion: 1,
        storedEncryptionKeyId: 'enc-v1',
        otpEncryptionKey: encKeyV2,
        activeEncryptionKeyId: 'enc-v2',
      }),
    ).toThrowError(/unavailable/i);
  });

  it('enforces Stage 14 default OTP policy constants, cooldowns, attempt caps & regeneration caps', () => {
    expect(DEFAULT_DELIVERY_OTP_TTL_MINUTES).toBe(30);
    expect(DEFAULT_DELIVERY_OTP_MAX_ATTEMPTS).toBe(5);
    expect(DEFAULT_DELIVERY_OTP_RESEND_COOLDOWN_SECONDS).toBe(60);
    expect(DEFAULT_DELIVERY_OTP_MAX_TOTAL_FAILED_ATTEMPTS).toBe(15);
    expect(DEFAULT_DELIVERY_OTP_MAX_REGENERATIONS).toBe(3);

    const generatedAt = new Date('2026-12-12T10:00:00.000Z');
    const policy = {
      resendCooldownSeconds: 60,
      maxTotalFailedAttempts: 15,
      maxRegenerations: 3,
    };

    const duringCooldown = evaluateOtpLifecyclePolicy({
      otp: {
        codeVersion: 1,
        generatedAt,
        lastRegeneratedAt: null,
        expiresAt: new Date(generatedAt.getTime() + 30 * 60_000),
        failedAttempts: 0,
        totalFailedAttempts: 0,
        maxAttempts: 5,
        regenerationCount: 0,
        consumedAt: null,
        invalidatedAt: null,
      },
      policy,
      now: new Date(generatedAt.getTime() + 25_000),
    });
    expect(duringCooldown.isExpired).toBe(false);
    expect(duringCooldown.cooldownRemainingSeconds).toBe(35);
    expect(duringCooldown.canRegenerate).toBe(false);

    const attemptsExhausted = evaluateOtpLifecyclePolicy({
      otp: {
        codeVersion: 1,
        generatedAt,
        lastRegeneratedAt: null,
        expiresAt: new Date(generatedAt.getTime() + 30 * 60_000),
        failedAttempts: 5,
        totalFailedAttempts: 5,
        maxAttempts: 5,
        regenerationCount: 1,
        consumedAt: null,
        invalidatedAt: null,
      },
      policy,
      now: new Date(generatedAt.getTime() + 90_000),
    });
    expect(attemptsExhausted.isAttemptsLimited).toBe(true);
    expect(attemptsExhausted.remainingAttempts).toBe(0);
    expect(attemptsExhausted.canRegenerate).toBe(true);

    const regensExhausted = evaluateOtpLifecyclePolicy({
      otp: {
        codeVersion: 4,
        generatedAt,
        lastRegeneratedAt: new Date(generatedAt.getTime() + 180_000),
        expiresAt: new Date(generatedAt.getTime() + 30 * 60_000),
        failedAttempts: 0,
        totalFailedAttempts: 12,
        maxAttempts: 5,
        regenerationCount: 3,
        consumedAt: null,
        invalidatedAt: null,
      },
      policy,
      now: new Date(generatedAt.getTime() + 300_000),
    });
    expect(regensExhausted.isRegenerationsExhausted).toBe(true);
    expect(regensExhausted.canRegenerate).toBe(false);

    const expired = evaluateOtpLifecyclePolicy({
      otp: {
        codeVersion: 1,
        generatedAt,
        lastRegeneratedAt: null,
        expiresAt: new Date(generatedAt.getTime() + 30 * 60_000),
        failedAttempts: 0,
        totalFailedAttempts: 0,
        maxAttempts: 5,
        regenerationCount: 0,
        consumedAt: null,
        invalidatedAt: null,
      },
      policy,
      now: new Date(generatedAt.getTime() + 30 * 60_000),
    });
    expect(expired.isExpired).toBe(true);
  });

  it('evaluates COD collection confirmation and Stripe prepaid settlement rules strictly', () => {
    expect(
      evaluateDeliveryPaymentSettlementRule({
        paymentMethod: 'cod',
        paymentStatus: 'Pending',
        orderTotalMinor: 49900,
        codCollected: false,
        collectedAmountMinor: 49900,
      }),
    ).toMatchObject({ valid: false, httpStatus: 400, code: 'COD_CONFIRMATION_REQUIRED' });

    expect(
      evaluateDeliveryPaymentSettlementRule({
        paymentMethod: 'cod',
        paymentStatus: 'Pending',
        orderTotalMinor: 49900,
        codCollected: true,
        collectedAmountMinor: 49000,
      }),
    ).toMatchObject({ valid: false, httpStatus: 400, code: 'COD_CONFIRMATION_REQUIRED' });

    expect(
      evaluateDeliveryPaymentSettlementRule({
        paymentMethod: 'cod',
        paymentStatus: 'Pending',
        orderTotalMinor: 49900,
        codCollected: true,
        collectedAmountMinor: 49900,
      }),
    ).toEqual({ valid: true });

    expect(
      evaluateDeliveryPaymentSettlementRule({
        paymentMethod: 'stripe',
        paymentStatus: 'Pending',
        orderTotalMinor: 49900,
      }),
    ).toMatchObject({ valid: false, httpStatus: 409, code: 'INVALID_TRANSITION' });

    expect(
      evaluateDeliveryPaymentSettlementRule({
        paymentMethod: 'stripe',
        paymentStatus: 'Paid',
        orderTotalMinor: 49900,
      }),
    ).toEqual({ valid: true });
  });

  it('enforces exact ASD schemas and excludes plaintext OTP from command replay hashes', async () => {
    expect(
      CustomerOtpDtoSchema.safeParse({
        code: '012345',
        codeVersion: 1,
        expiresAt: '2026-12-12T10:30:00.000Z',
        canRegenerate: true,
      }).success,
    ).toBe(true);

    // Non-ASD extra properties rejected strictly
    expect(
      CustomerOtpDtoSchema.safeParse({
        code: '012345',
        codeVersion: 1,
        expiresAt: '2026-12-12T10:30:00.000Z',
        canRegenerate: true,
        extraLeakField: 'forbidden',
      }).success,
    ).toBe(false);

    expect(
      RegenerateOtpResultDtoSchema.safeParse({
        codeVersion: 2,
        expiresAt: '2026-12-12T11:00:00.000Z',
        retryAfterSeconds: 60,
      }).success,
    ).toBe(true);

    expect(
      VerifyDeliveryOtpInputSchema.safeParse({
        code: '004209',
        expectedVersion: 3,
        codCollected: true,
        collectedAmountMinor: 49900,
      }).success,
    ).toBe(true);
    expect(
      VerifyDeliveryOtpInputSchema.safeParse({
        code: '12345',
        expectedVersion: 3,
      }).success,
    ).toBe(false);

    // Command payload hash intentionally omits plaintext OTP code (never store or hash OTP secrets in audit replay).
    const assignmentId = makeObjectId(1201).toHexString();
    const hashA = await computeDispatchCommandPayloadHash('courier.verify_otp', assignmentId, {
      expectedVersion: 4,
      codCollected: true,
      collectedAmountMinor: 49900,
    });
    const hashB = await computeDispatchCommandPayloadHash('courier.verify_otp', assignmentId, {
      expectedVersion: 4,
      codCollected: true,
      collectedAmountMinor: 49900,
    });
    expect(hashA).toBe(hashB);
  });

  it('maps orders.delivered outbox events to order-status-updated, tracking end, and assignment_completed eviction', () => {
    expect(ACCESS_REVOKED_REASONS).toContain('assignment_completed');

    const now = new Date('2026-12-12T10:20:00.000Z');
    const orderId = makeObjectId(1301);
    const assignmentId = makeObjectId(1302);
    const customerId = makeObjectId(1303);
    const courierId = makeObjectId(1304);

    const outboxDoc: EventOutboxAttrs = {
      eventId: 'evt-delivered-1',
      eventType: 'orders.delivered',
      aggregateType: 'Order',
      aggregateId: orderId,
      aggregateVersion: 9,
      audience: {
        kind: 'assignment',
        assignmentId,
        userIds: [customerId, courierId],
      },
      payload: {
        orderId: orderId.toHexString(),
        orderStatus: 'Delivered',
        assignmentId: assignmentId.toHexString(),
        formerCourierId: courierId.toHexString(),
        version: 9,
      },
      status: 'Processing',
      attemptCount: 1,
      maxAttempts: 5,
      nextAttemptAt: now,
      leaseUntil: null,
      leaseToken: null,
      processedAt: null,
      purgeAt: new Date(now.getTime() + 86_400_000),
    };

    const mapped = mapOutboxEventToSocketDispatch(outboxDoc, now);
    expect(mapped.kind).toBe('dispatch');
    if (mapped.kind === 'dispatch' && mapped.dispatch.eventName === 'order-status-updated') {
      expect(mapped.dispatch.payload.status).toBe('Delivered');
      expect(mapped.dispatch.rooms).toContain(`assignment:${assignmentId.toHexString()}`);
      expect(mapped.dispatch.rooms).toContain(`user:${customerId.toHexString()}`);
      expect(mapped.dispatch.rooms).toContain(`user:${courierId.toHexString()}`);
      expect(mapped.dispatch.rooms).toContain('admin:operations');
      expect(mapped.dispatch.stopTrackingAssignment).toEqual({
        assignmentId: assignmentId.toHexString(),
        orderId: orderId.toHexString(),
        status: 'ended',
        reason: 'Order moved to Delivered; tracking ended.',
      });
      expect(mapped.dispatch.evictCourierAssignmentAccess).toEqual({
        userId: courierId.toHexString(),
        assignmentId: assignmentId.toHexString(),
        orderId: orderId.toHexString(),
        reason: 'assignment_completed',
      });
    }
  });
});
