import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import {
  STAGE_12_COLLECTION_NAMES,
  computeDispatchCommandPayloadHash,
  type DriverLocationUpdatePayload,
} from '@quickcart/contracts';
import {
  assertOtpCryptoKeysConfigured,
  calculateGeoDistanceMeters,
  decryptDeliveryOtpCode,
  deriveTrackingConnectionState,
  encryptAndProtectDeliveryOtp,
  evaluateAdminResolveFailureRule,
  evaluateCourierFailRule,
  evaluateCourierPickupRule,
  evaluateCourierStartTripRule,
  evaluateDriverLocationSample,
  evaluateOrderTrackingViewerAccess,
  generateSixDigitDeliveryOtp,
  isTrackingLocationStale,
  mapOutboxEventToSocketDispatch,
  reconcileFailureResolutionItems,
  shouldEmitGpsSample,
  verifyDeliveryOtpCode,
  type DispatchAssignmentLike,
  type DispatchOrderLike,
} from '@quickcart/domain';
import { getStage12IndexManifest, type EventOutboxAttrs } from '@quickcart/persistence';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

describe('Stage 12 OTP cryptography, GPS validation, tracking state, custody rules & outbox mapping', () => {
  const otpEncryptionKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const otpHmacKey = 'stage12-test-otp-hmac-key-material-32chars';

  it('requires valid 32+ char OTP encryption & HMAC keys and round-trips AES-256-GCM + HMAC-SHA256 verification', () => {
    expect(() =>
      assertOtpCryptoKeysConfigured({ otpEncryptionKey: undefined, otpHmacKey }),
    ).toThrowError(/UNAVAILABLE|OTP/i);

    expect(() =>
      assertOtpCryptoKeysConfigured({ otpEncryptionKey: 'short-key', otpHmacKey }),
    ).toThrowError(/UNAVAILABLE|OTP/i);

    expect(() =>
      assertOtpCryptoKeysConfigured({ otpEncryptionKey, otpHmacKey: 'short' }),
    ).toThrowError(/UNAVAILABLE|OTP/i);

    const validatedKeys = assertOtpCryptoKeysConfigured({ otpEncryptionKey, otpHmacKey });
    expect(validatedKeys.otpEncryptionKey).toBe(otpEncryptionKey);
    expect(validatedKeys.otpHmacKey).toBe(otpHmacKey);

    const code = generateSixDigitDeliveryOtp();
    expect(code).toMatch(/^\d{6}$/);

    const orderId = makeObjectId(100).toHexString();
    const assignmentId = makeObjectId(200).toHexString();
    const customerId = makeObjectId(300).toHexString();

    const encrypted = encryptAndProtectDeliveryOtp({
      code,
      orderId,
      assignmentId,
      customerId,
      otpEncryptionKey,
      otpHmacKey,
    });

    expect(encrypted.ciphertext).not.toContain(code);
    expect(encrypted.verifier).toMatch(/^[0-9a-f]{64}$/);
    expect(encrypted.codeVersion).toBe(1);
    expect(encrypted.encryptionKeyId).toBe('enc-v1');
    expect(encrypted.verifierKeyId).toBe('hmac-v1');

    const decrypted = decryptDeliveryOtpCode({
      ciphertext: encrypted.ciphertext,
      nonce: encrypted.nonce,
      authTag: encrypted.authTag,
      orderId,
      assignmentId,
      customerId,
      codeVersion: encrypted.codeVersion,
      otpEncryptionKey,
    });
    expect(decrypted).toBe(code);

    // Mismatched AAD customerId must fail GCM authentication
    expect(() =>
      decryptDeliveryOtpCode({
        ciphertext: encrypted.ciphertext,
        nonce: encrypted.nonce,
        authTag: encrypted.authTag,
        orderId,
        assignmentId,
        customerId: makeObjectId(999).toHexString(),
        codeVersion: encrypted.codeVersion,
        otpEncryptionKey,
      }),
    ).toThrow();

    expect(
      verifyDeliveryOtpCode({
        candidateCode: code,
        orderId,
        assignmentId,
        codeVersion: encrypted.codeVersion,
        expectedVerifier: encrypted.verifier,
        otpHmacKey,
      }),
    ).toBe(true);

    expect(
      verifyDeliveryOtpCode({
        candidateCode: code === '000000' ? '111111' : '000000',
        orderId,
        assignmentId,
        codeVersion: encrypted.codeVersion,
        expectedVerifier: encrypted.verifier,
        otpHmacKey,
      }),
    ).toBe(false);
  });

  it('validates driver GPS samples, sampling gates, staleness thresholds & tracking connection state', () => {
    const now = new Date('2026-12-11T09:00:00.000Z');
    const assignmentId = makeObjectId(501).toHexString();
    const baseSample: DriverLocationUpdatePayload = {
      assignmentId,
      lat: 12.9716,
      lng: 77.5946,
      accuracyMeters: 15,
      capturedAt: new Date(now.getTime() - 2_000).toISOString(),
      sequence: 2,
      streamEpoch: 'epoch_active_0001',
    };

    expect(
      evaluateDriverLocationSample({
        sample: { ...baseSample, streamEpoch: 'wrong_epoch_0001' },
        expectedStreamEpoch: 'epoch_active_0001',
        lastAccepted: null,
        now,
      }),
    ).toMatchObject({ accepted: false, code: 'STREAM_EPOCH_INVALID', httpStatus: 409 });

    expect(
      evaluateDriverLocationSample({
        sample: { ...baseSample, accuracyMeters: 160 },
        expectedStreamEpoch: 'epoch_active_0001',
        lastAccepted: null,
        now,
      }),
    ).toMatchObject({ accepted: false, code: 'STALE_LOCATION', httpStatus: 400 });

    expect(
      evaluateDriverLocationSample({
        sample: { ...baseSample, capturedAt: new Date(now.getTime() - 90_000).toISOString() },
        expectedStreamEpoch: 'epoch_active_0001',
        lastAccepted: null,
        now,
      }),
    ).toMatchObject({ accepted: false, code: 'STALE_LOCATION', httpStatus: 400 });

    expect(
      evaluateDriverLocationSample({
        sample: { ...baseSample, capturedAt: new Date(now.getTime() + 30_000).toISOString() },
        expectedStreamEpoch: 'epoch_active_0001',
        lastAccepted: null,
        now,
      }),
    ).toMatchObject({ accepted: false, code: 'STALE_LOCATION', httpStatus: 400 });

    const lastAccepted = {
      streamEpoch: 'epoch_active_0001',
      sequence: 2,
      acceptedAt: new Date(now.getTime() - 500),
      lat: 12.9716,
      lng: 77.5946,
    };

    expect(
      evaluateDriverLocationSample({
        sample: { ...baseSample, sequence: 2 },
        expectedStreamEpoch: 'epoch_active_0001',
        lastAccepted,
        now,
      }),
    ).toMatchObject({ accepted: false, code: 'STALE_LOCATION', httpStatus: 409 });

    expect(
      evaluateDriverLocationSample({
        sample: { ...baseSample, sequence: 3 },
        expectedStreamEpoch: 'epoch_active_0001',
        lastAccepted,
        now,
      }),
    ).toMatchObject({ accepted: false, code: 'RATE_LIMITED', httpStatus: 429 });

    const okResult = evaluateDriverLocationSample({
      sample: { ...baseSample, lat: 12.972, sequence: 3 },
      expectedStreamEpoch: 'epoch_active_0001',
      lastAccepted: {
        ...lastAccepted,
        acceptedAt: new Date(now.getTime() - 2_000),
      },
      now,
    });
    expect(okResult.accepted).toBe(true);
    if (okResult.accepted) {
      expect(okResult.distanceFromPreviousMeters).toBeGreaterThan(30);
    }

    expect(
      calculateGeoDistanceMeters({ lat: 12.9716, lng: 77.5946 }, { lat: 12.9716, lng: 77.5946 }),
    ).toBe(0);

    expect(
      shouldEmitGpsSample({
        current: { lat: 12.9716, lng: 77.5946 },
        lastSent: null,
        nowMs: now.getTime(),
      }),
    ).toBe(true);

    expect(
      shouldEmitGpsSample({
        current: { lat: 12.97161, lng: 77.5946 },
        lastSent: {
          coordinates: { lat: 12.9716, lng: 77.5946 },
          sentAtMs: now.getTime() - 2_000,
        },
        nowMs: now.getTime(),
      }),
    ).toBe(false);

    expect(
      shouldEmitGpsSample({
        current: { lat: 12.972, lng: 77.5946 },
        lastSent: {
          coordinates: { lat: 12.9716, lng: 77.5946 },
          sentAtMs: now.getTime() - 1_500,
        },
        nowMs: now.getTime(),
      }),
    ).toBe(true);

    expect(
      isTrackingLocationStale({
        orderStatus: 'OutForDelivery',
        assignmentStatus: 'Assigned',
        assignmentIsActive: true,
        lastAcceptedAt: new Date(now.getTime() - 45_000),
        startedAt: new Date(now.getTime() - 120_000),
        staleLocationSeconds: 30,
        now,
      }),
    ).toBe(true);

    expect(
      deriveTrackingConnectionState({
        orderStatus: 'OutForDelivery',
        assignmentStatus: 'Assigned',
        assignmentIsActive: true,
        lastAcceptedAt: new Date(now.getTime() - 10_000),
        startedAt: new Date(now.getTime() - 60_000),
        staleLocationSeconds: 30,
        now,
      }),
    ).toBe('active');

    expect(
      deriveTrackingConnectionState({
        orderStatus: 'PickedUp',
        assignmentStatus: 'Assigned',
        assignmentIsActive: true,
        lastAcceptedAt: null,
        startedAt: null,
        staleLocationSeconds: 30,
        now,
      }),
    ).toBe('inactive');

    expect(
      deriveTrackingConnectionState({
        orderStatus: 'DeliveryFailed',
        assignmentStatus: 'Failed',
        assignmentIsActive: false,
        lastAcceptedAt: null,
        startedAt: null,
        staleLocationSeconds: 30,
        now,
      }),
    ).toBe('ended');
  });

  it('evaluates pickup, trip start, failure, custody resolution, and tracking viewer permissions accurately', () => {
    const orderId = makeObjectId(1);
    const assignmentId = makeObjectId(2);
    const courierId = makeObjectId(3);
    const otherCourierId = makeObjectId(4);
    const customerId = makeObjectId(5);
    const otherCustomerId = makeObjectId(6);
    const adminId = makeObjectId(7);

    const assignedOrder: DispatchOrderLike = {
      _id: orderId,
      orderStatus: 'Assigned',
      currentAssignmentId: assignmentId,
      deliveryPartnerId: courierId,
    };
    const assignedAssignment: DispatchAssignmentLike = {
      _id: assignmentId,
      orderId,
      status: 'Assigned',
      custodyStatus: 'None',
      isActive: true,
      assignedTo: courierId,
      expiresAt: new Date('2026-12-11T10:00:00.000Z'),
      pickedUpAt: null,
      startedAt: null,
    };

    expect(
      evaluateCourierPickupRule({
        order: assignedOrder,
        assignment: assignedAssignment,
        courierId,
      }),
    ).toEqual({ allowed: true });

    expect(
      evaluateCourierPickupRule({
        order: assignedOrder,
        assignment: assignedAssignment,
        courierId: otherCourierId,
      }),
    ).toMatchObject({ allowed: false, code: 'FORBIDDEN', httpStatus: 403 });

    expect(
      evaluateCourierPickupRule({
        order: assignedOrder,
        assignment: { ...assignedAssignment, status: 'Cancelled', isActive: false },
        courierId,
      }),
    ).toMatchObject({ allowed: false, code: 'ASSIGNMENT_REVOKED', httpStatus: 409 });

    const pickedUpAt = new Date('2026-12-11T09:10:00.000Z');
    expect(
      evaluateCourierStartTripRule({
        order: { ...assignedOrder, orderStatus: 'PickedUp' },
        assignment: { ...assignedAssignment, custodyStatus: 'Held', pickedUpAt },
        courierId,
      }),
    ).toEqual({ allowed: true });

    expect(
      evaluateCourierStartTripRule({
        order: { ...assignedOrder, orderStatus: 'PickedUp' },
        assignment: { ...assignedAssignment, custodyStatus: 'None', pickedUpAt: null },
        courierId,
      }),
    ).toMatchObject({ allowed: false, code: 'INVALID_TRANSITION', httpStatus: 409 });

    expect(
      evaluateCourierFailRule({
        order: { ...assignedOrder, orderStatus: 'OutForDelivery' },
        assignment: {
          ...assignedAssignment,
          custodyStatus: 'Held',
          pickedUpAt,
          startedAt: new Date('2026-12-11T09:12:00.000Z'),
        },
        courierId,
      }),
    ).toEqual({ allowed: true });

    expect(
      evaluateCourierFailRule({
        order: assignedOrder,
        assignment: assignedAssignment,
        courierId,
      }),
    ).toMatchObject({ allowed: false, code: 'INVALID_TRANSITION', httpStatus: 409 });

    expect(
      evaluateAdminResolveFailureRule({
        order: { ...assignedOrder, orderStatus: 'DeliveryFailed' },
        assignment: {
          ...assignedAssignment,
          status: 'Failed',
          custodyStatus: 'Held',
          isActive: false,
        },
      }),
    ).toEqual({ allowed: true });

    const prod1 = makeObjectId(11);
    const prod2 = makeObjectId(12);
    expect(
      reconcileFailureResolutionItems({
        orderItems: [
          { productId: prod1, sku: 'S1', name: 'Apples', quantity: 3 },
          { productId: prod2, sku: 'S2', name: 'Milk', quantity: 2 },
        ],
        inputItems: [
          {
            productId: prod1.toHexString(),
            returnedSellableQty: 2,
            damagedQty: 1,
            missingQty: 0,
          },
          {
            productId: prod2.toHexString(),
            returnedSellableQty: 1,
            damagedQty: 0,
            missingQty: 1,
          },
        ],
      }),
    ).toEqual({
      valid: true,
      items: [
        {
          productId: prod1.toHexString(),
          sku: 'S1',
          name: 'Apples',
          committedQty: 3,
          returnedSellableQty: 2,
          damagedQty: 1,
          missingQty: 0,
          replacementNeededQty: 1,
        },
        {
          productId: prod2.toHexString(),
          sku: 'S2',
          name: 'Milk',
          committedQty: 2,
          returnedSellableQty: 1,
          damagedQty: 0,
          missingQty: 1,
          replacementNeededQty: 1,
        },
      ],
    });

    expect(
      reconcileFailureResolutionItems({
        orderItems: [{ productId: prod1, sku: 'S1', name: 'Apples', quantity: 3 }],
        inputItems: [
          {
            productId: prod1.toHexString(),
            returnedSellableQty: 2,
            damagedQty: 0,
            missingQty: 0,
          },
        ],
      }),
    ).toMatchObject({ valid: false, code: 'CUSTODY_MISMATCH' });

    const trackingCtx = {
      orderCustomerId: customerId,
      orderStatus: 'OutForDelivery' as const,
      orderCurrentAssignmentId: assignmentId,
      orderDeliveryPartnerId: courierId,
      assignment: {
        _id: assignmentId,
        status: 'Assigned' as const,
        isActive: true,
        assignedTo: courierId,
        custodyStatus: 'Held' as const,
      },
    };
    expect(
      evaluateOrderTrackingViewerAccess({
        actorId: customerId.toHexString(),
        actorRole: 'customer',
        order: trackingCtx,
      }),
    ).toEqual({ allowed: true, viewerKind: 'customer' });
    expect(
      evaluateOrderTrackingViewerAccess({
        actorId: otherCustomerId.toHexString(),
        actorRole: 'customer',
        order: trackingCtx,
      }),
    ).toEqual({ allowed: false });
    expect(
      evaluateOrderTrackingViewerAccess({
        actorId: courierId.toHexString(),
        actorRole: 'delivery',
        order: trackingCtx,
      }),
    ).toEqual({ allowed: true, viewerKind: 'courier' });
    expect(
      evaluateOrderTrackingViewerAccess({
        actorId: adminId.toHexString(),
        actorRole: 'admin',
        order: trackingCtx,
      }),
    ).toEqual({ allowed: true, viewerKind: 'admin' });
    expect(
      evaluateOrderTrackingViewerAccess({
        actorId: courierId.toHexString(),
        actorRole: 'delivery',
        order: {
          ...trackingCtx,
          orderStatus: 'DeliveryFailed',
          assignment: { ...trackingCtx.assignment, status: 'Failed', isActive: false },
        },
      }),
    ).toEqual({ allowed: false });
    expect(
      evaluateOrderTrackingViewerAccess({
        actorId: adminId.toHexString(),
        actorRole: 'admin',
        order: { ...trackingCtx, orderStatus: 'Delivered' },
      }),
    ).toEqual({ allowed: false });
  });

  it('maps Stage 12 outbox events, command hashes, collections, and index manifests cleanly', async () => {
    const now = new Date('2026-12-11T09:15:00.000Z');
    const orderId = makeObjectId(801);
    const assignmentId = makeObjectId(802);
    const customerId = makeObjectId(803);
    const courierId = makeObjectId(804);

    const outboxBase = {
      status: 'Processing' as const,
      attemptCount: 1,
      maxAttempts: 5,
      nextAttemptAt: now,
      leaseUntil: null,
      leaseToken: null,
      processedAt: null,
      purgeAt: new Date(now.getTime() + 86_400_000),
    };

    const failEvent: EventOutboxAttrs = {
      ...outboxBase,
      eventId: 'evt-fail-1',
      eventType: 'orders.delivery_failed',
      aggregateType: 'Order',
      aggregateId: orderId,
      aggregateVersion: 7,
      audience: {
        kind: 'assignment',
        assignmentId,
        userIds: [customerId, courierId],
      },
      payload: {
        orderId: orderId.toHexString(),
        orderStatus: 'DeliveryFailed',
        assignmentId: assignmentId.toHexString(),
        formerCourierId: courierId.toHexString(),
        version: 7,
      },
    };

    const mappedFail = mapOutboxEventToSocketDispatch(failEvent, now);
    expect(mappedFail.kind).toBe('dispatch');
    if (
      mappedFail.kind === 'dispatch' &&
      mappedFail.dispatch.eventName === 'order-status-updated'
    ) {
      expect(mappedFail.dispatch.evictCourierAssignmentAccess).toEqual({
        userId: courierId.toHexString(),
        assignmentId: assignmentId.toHexString(),
        orderId: orderId.toHexString(),
        reason: 'assignment_failed',
      });
      expect(mappedFail.dispatch.stopTrackingAssignment).toMatchObject({
        assignmentId: assignmentId.toHexString(),
        orderId: orderId.toHexString(),
        status: 'ended',
      });
      expect(mappedFail.dispatch.rooms).toContain(`assignment:${assignmentId.toHexString()}`);
      expect(mappedFail.dispatch.rooms).toContain('admin:operations');
    }

    const hashA = await computeDispatchCommandPayloadHash(
      'admin.resolve_failure',
      orderId.toHexString(),
      {
        assignmentId: assignmentId.toHexString(),
        decision: 'Cancel',
        reason: ' Goods damaged ',
        expectedVersion: 6,
        items: [
          {
            productId: makeObjectId(2).toHexString(),
            returnedSellableQty: 0,
            damagedQty: 1,
            missingQty: 0,
          },
          {
            productId: makeObjectId(1).toHexString(),
            returnedSellableQty: 2,
            damagedQty: 0,
            missingQty: 0,
          },
        ],
      },
    );
    const hashB = await computeDispatchCommandPayloadHash(
      'admin.resolve_failure',
      orderId.toHexString(),
      {
        assignmentId: assignmentId.toHexString(),
        decision: 'Cancel',
        reason: 'Goods damaged',
        expectedVersion: 6,
        items: [
          {
            productId: makeObjectId(1).toHexString(),
            returnedSellableQty: 2,
            damagedQty: 0,
            missingQty: 0,
          },
          {
            productId: makeObjectId(2).toHexString(),
            returnedSellableQty: 0,
            damagedQty: 1,
            missingQty: 0,
          },
        ],
      },
    );
    expect(hashA).toBe(hashB);

    expect(STAGE_12_COLLECTION_NAMES).toEqual(['deliveryotps']);
    const manifest = getStage12IndexManifest();
    expect(manifest).toHaveLength(4);
    expect(manifest.filter((m) => m.collection === 'deliveryotps')).toHaveLength(3);
    expect(manifest.filter((m) => m.collection === 'deliveryassignments')).toHaveLength(1);
  });
});
