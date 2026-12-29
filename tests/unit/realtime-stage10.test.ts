import crypto from 'node:crypto';
import { Types } from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import {
  ADMIN_OPERATIONS_ROOM,
  DELIVERY_PARTNERS_ROOM,
  MAX_RETAINED_SOCKET_EVENT_IDS,
  OrderStatusUpdatedEventPayloadSchema,
  SOCKET_EVENT_CONTRACT_REGISTRY,
  STAGE_10_API_083_ENABLED,
  appendBoundedEventId,
  applyRealtimeOrderEventToState,
  buildAssignmentRoom,
  buildUserRoom,
  computeReconnectDelayMs,
  createOrderTrackingState,
  reconcileRestSnapshotWithBufferedEvents,
} from '@quickcart/contracts';
import {
  RealtimeDomainError,
  computeAuthorizedSocketBaseRooms,
  evaluateConnectedSocketSessionValidity,
  evaluateCourierClaimEligibility,
  generateEd25519SocketKeyPair,
  isSocketOriginAllowed,
  issueSocketTokenService,
  mapOutboxEventToSocketDispatch,
  mintSocketToken,
  resolveOrderRoomParticipants,
  resolveSocketKeyMaterial,
  verifySocketTokenClaims,
} from '@quickcart/domain';
import type { EventOutboxAttrs } from '@quickcart/persistence';

describe('Stage 10 Realtime Contracts, Token Authority, Room Authorization & Recovery', () => {
  it('enforces Stage 10 registry boundaries and disabled API-083 default', () => {
    expect(STAGE_10_API_083_ENABLED).toBe(false);
    expect(SOCKET_EVENT_CONTRACT_REGISTRY.heartbeat.stage10Active).toBe(true);
    expect(SOCKET_EVENT_CONTRACT_REGISTRY['join-order-room'].stage10Active).toBe(true);
    expect(SOCKET_EVENT_CONTRACT_REGISTRY['order-status-updated'].stage10Active).toBe(true);
    expect(SOCKET_EVENT_CONTRACT_REGISTRY['access-revoked'].stage10Active).toBe(true);
    expect(SOCKET_EVENT_CONTRACT_REGISTRY['driver-location-update'].stage10Active).toBe(false);
    expect(SOCKET_EVENT_CONTRACT_REGISTRY['chat-send'].stage10Active).toBe(false);

    const oid = new Types.ObjectId().toHexString();
    expect(buildUserRoom(oid)).toBe(`user:${oid}`);
    expect(buildAssignmentRoom(oid)).toBe(`assignment:${oid}`);
    expect(() => buildUserRoom('not-an-object-id')).toThrow();
  });

  it('mints and verifies Ed25519 (EdDSA) and HS256 socket tokens while blocking tampering, expiry, and alg confusion', () => {
    const userId = new Types.ObjectId().toHexString();
    const { privateKeyPem, publicKeyPem } = generateEd25519SocketKeyPair();
    const now = new Date('2026-12-10T10:00:00.000Z');

    const minted = mintSocketToken({
      userId,
      sessionId: 'sess_stage10_valid_0001',
      sessionVersion: 3,
      role: 'customer',
      signingKey: privateKeyPem,
      ttlSeconds: 120,
      now,
    });

    const verified = verifySocketTokenClaims(minted.token, {
      verifyKey: publicKeyPem,
      now: new Date(now.getTime() + 60_000),
    });
    expect(verified.sub).toBe(userId);
    expect(verified.sid).toBe('sess_stage10_valid_0001');
    expect(verified.sv).toBe(3);
    expect(verified.role).toBe('customer');
    expect(verified.iss).toBe('quickcart-web');
    expect(verified.aud).toBe('quickcart-realtime');

    // Expired token rejected with TOKEN_EXPIRED
    expect(() =>
      verifySocketTokenClaims(minted.token, {
        verifyKey: publicKeyPem,
        now: new Date(now.getTime() + 125_000),
      }),
    ).toThrowError(RealtimeDomainError);
    try {
      verifySocketTokenClaims(minted.token, {
        verifyKey: publicKeyPem,
        now: new Date(now.getTime() + 125_000),
      });
    } catch (err) {
      expect((err as RealtimeDomainError).code).toBe('TOKEN_EXPIRED');
    }

    // Wrong key pair rejected
    const otherKeys = generateEd25519SocketKeyPair();
    expect(() =>
      verifySocketTokenClaims(minted.token, {
        verifyKey: otherKeys.publicKeyPem,
        now,
      }),
    ).toThrow(/signature is invalid/i);

    // alg: none attack rejected
    const [, payloadSeg] = minted.token.split('.');
    const algNoneToken = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${payloadSeg}.`;
    expect(() =>
      verifySocketTokenClaims(algNoneToken, {
        verifyKey: publicKeyPem,
        now,
      }),
    ).toThrow(/Invalid|format|algorithm/i);

    // Key confusion attack: HS256 signed with public PEM rejected when verifyKey is public PEM
    const headerHs256 = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString(
      'base64url',
    );
    const macWithPublicPem = crypto
      .createHmac('sha256', publicKeyPem)
      .update(`${headerHs256}.${payloadSeg}`)
      .digest('base64url');
    expect(() =>
      verifySocketTokenClaims(`${headerHs256}.${payloadSeg}.${macWithPublicPem}`, {
        verifyKey: publicKeyPem,
        now,
      }),
    ).toThrow(/algorithm does not match/i);

    // Symmetric HS256 roundtrip + future iat check
    const symKey = 'stage10-symmetric-hmac-test-key-32-chars';
    const symMinted = mintSocketToken({
      userId,
      sessionId: 'sess_stage10_sym_0001',
      sessionVersion: 1,
      role: 'admin',
      signingKey: symKey,
      ttlSeconds: 120,
      now,
    });
    expect(verifySocketTokenClaims(symMinted.token, { verifyKey: symKey, now }).role).toBe('admin');

    expect(() =>
      verifySocketTokenClaims(symMinted.token, {
        verifyKey: symKey,
        now: new Date(now.getTime() - 120_000),
      }),
    ).toThrow(/issued-at/i);

    // Environment key resolution strictly forbids fallback outside local/test
    expect(
      resolveSocketKeyMaterial(undefined, 'local', 'SOCKET_TOKEN_SIGNING_KEY').length,
    ).toBeGreaterThanOrEqual(32);
    expect(() =>
      resolveSocketKeyMaterial(undefined, 'staging', 'SOCKET_TOKEN_SIGNING_KEY'),
    ).toThrow(/required outside local\/test/);
  });

  it('derives server rooms and validates session/courier/assignment access fail-closed', async () => {
    const customerId = new Types.ObjectId().toHexString();
    const deliveryId = new Types.ObjectId().toHexString();
    const adminId = new Types.ObjectId().toHexString();
    const assignmentId = new Types.ObjectId().toHexString();

    expect(
      computeAuthorizedSocketBaseRooms({ userId: customerId, role: 'customer', status: 'Active' }),
    ).toEqual([`user:${customerId}`]);

    // Delivery role literal `'delivery'` stays distinct from room `'role:delivery_partners'`
    expect(
      computeAuthorizedSocketBaseRooms({ userId: deliveryId, role: 'delivery', status: 'Active' }),
    ).toEqual([`user:${deliveryId}`, DELIVERY_PARTNERS_ROOM]);

    expect(
      computeAuthorizedSocketBaseRooms({ userId: adminId, role: 'admin', status: 'Active' }),
    ).toEqual([`user:${adminId}`, ADMIN_OPERATIONS_ROOM]);

    expect(
      computeAuthorizedSocketBaseRooms({
        userId: deliveryId,
        role: 'delivery',
        status: 'Suspended',
      }),
    ).toEqual([]);

    // Claim eligibility requires active + isAvailable + zero active assignment/order
    expect(
      evaluateCourierClaimEligibility({
        role: 'delivery',
        status: 'Active',
        isAvailable: true,
        activeOrderId: null,
        activeAssignmentId: null,
      }),
    ).toBe(true);
    expect(
      evaluateCourierClaimEligibility({
        role: 'delivery',
        status: 'Active',
        isAvailable: false,
        activeOrderId: null,
        activeAssignmentId: null,
      }),
    ).toBe(false);
    expect(
      evaluateCourierClaimEligibility({
        role: 'delivery',
        status: 'Active',
        isAvailable: true,
        activeOrderId: new Types.ObjectId(),
        activeAssignmentId: null,
      }),
    ).toBe(false);

    // Connected session revalidation catches suspension, version bumps, role changes, and revocation
    const now = new Date('2026-12-10T10:00:00.000Z');
    const baseUser = {
      userId: customerId,
      role: 'customer' as const,
      status: 'Active' as const,
      isAvailable: false,
      activeOrderId: null,
      activeAssignmentId: null,
      sessionVersion: 2,
    };
    const baseSession = {
      userId: customerId,
      sessionId: 'sess_active_123456789',
      sessionVersion: 2,
      revokedAt: null,
      expiresAt: new Date(now.getTime() + 600_000),
    };

    expect(
      evaluateConnectedSocketSessionValidity({
        user: baseUser,
        session: baseSession,
        claimSessionVersion: 2,
        claimRole: 'customer',
        tokenExpiresAtMs: now.getTime() + 60_000,
        now,
      }),
    ).toEqual({ valid: true });

    expect(
      evaluateConnectedSocketSessionValidity({
        user: baseUser,
        session: { ...baseSession, revokedAt: now },
        claimSessionVersion: 2,
        claimRole: 'customer',
        tokenExpiresAtMs: now.getTime() + 60_000,
        now,
      }),
    ).toMatchObject({ valid: false, code: 'SESSION_REVOKED', reason: 'session_revoked' });

    expect(
      evaluateConnectedSocketSessionValidity({
        user: { ...baseUser, status: 'Suspended' },
        session: baseSession,
        claimSessionVersion: 2,
        claimRole: 'customer',
        tokenExpiresAtMs: now.getTime() + 60_000,
        now,
      }),
    ).toMatchObject({ valid: false, code: 'ACCOUNT_SUSPENDED', reason: 'account_suspended' });

    expect(
      evaluateConnectedSocketSessionValidity({
        user: { ...baseUser, sessionVersion: 3 },
        session: baseSession,
        claimSessionVersion: 2,
        claimRole: 'customer',
        tokenExpiresAtMs: now.getTime() + 60_000,
        now,
      }),
    ).toMatchObject({ valid: false, code: 'SESSION_REVOKED' });

    // API-012 token service blocks PendingActivation via validateSession option
    await expect(
      issueSocketTokenService({
        session: {
          userId: customerId,
          sessionId: 'sess_pending_0000001',
          sessionVersion: 1,
          role: 'customer',
          status: 'Active',
        },
        signingKey: 'local-unit-test-signing-key-32-chars!',
        validateSession: vi.fn().mockRejectedValue(
          new RealtimeDomainError({
            httpStatus: 403,
            code: 'ACCOUNT_NOT_ACTIVE',
            message: 'Account must be active.',
          }),
        ),
      }),
    ).rejects.toMatchObject({ code: 'ACCOUNT_NOT_ACTIVE', httpStatus: 403 });

    // Origin allowlist normalization and strict checks
    expect(isSocketOriginAllowed('http://localhost:3000/', ['http://localhost:3000'])).toBe(true);
    expect(isSocketOriginAllowed('https://evil.example', ['http://localhost:3000'])).toBe(false);
    expect(
      isSocketOriginAllowed(undefined, ['http://localhost:3000'], { requireOriginHeader: true }),
    ).toBe(false);

    // join-order-room participant authorization: fails closed unless explicitly proven
    expect(
      resolveOrderRoomParticipants({
        orderCustomerId: customerId,
        orderCurrentAssignmentId: assignmentId,
        orderDeliveryPartnerId: deliveryId,
        requestedAssignmentId: assignmentId,
        actorUserId: customerId,
        actorRole: 'customer',
      }).allowed,
    ).toBe(false);

    expect(
      resolveOrderRoomParticipants({
        orderCustomerId: customerId,
        orderCurrentAssignmentId: assignmentId,
        orderDeliveryPartnerId: deliveryId,
        requestedAssignmentId: assignmentId,
        actorUserId: adminId,
        actorRole: 'admin',
        assignmentAuthorized: true,
      }).allowed,
    ).toBe(false);

    expect(
      resolveOrderRoomParticipants({
        orderCustomerId: customerId,
        orderCurrentAssignmentId: assignmentId,
        orderDeliveryPartnerId: deliveryId,
        requestedAssignmentId: assignmentId,
        actorUserId: customerId,
        actorRole: 'customer',
        assignmentAuthorized: true,
      }),
    ).toEqual({ allowed: true, room: `assignment:${assignmentId}` });
  });

  it('projects Stage 07-09 EventOutbox records into minimal non-PII broadcasts and isolates unrelated rooms', () => {
    const orderObjectId = new Types.ObjectId();
    const customerObjectId = new Types.ObjectId();
    const outboxEvent: EventOutboxAttrs & { _id: Types.ObjectId } = {
      _id: new Types.ObjectId(),
      eventId: 'evt-order-prep-001',
      eventType: 'orders.preparing',
      aggregateType: 'Order',
      aggregateId: orderObjectId,
      aggregateVersion: 2,
      audience: {
        kind: 'user',
        userIds: [customerObjectId],
      },
      payload: {
        orderId: orderObjectId.toHexString(),
        orderStatus: 'Preparing',
        version: 2,
        deliveryAddress: 'SHOULD_NEVER_BE_PROJECTED',
        contactPhone: '+919999999999',
      },
      status: 'Processing',
      attemptCount: 1,
      maxAttempts: 5,
      nextAttemptAt: new Date(),
      leaseUntil: new Date(Date.now() + 30_000),
      leaseToken: 'lease-1',
      processedAt: null,
      purgeAt: null,
      createdAt: new Date('2026-12-10T10:05:00.000Z'),
    };

    const mapped = mapOutboxEventToSocketDispatch(
      outboxEvent,
      new Date('2026-12-10T10:05:01.000Z'),
    );
    expect(mapped.kind).toBe('dispatch');
    if (mapped.kind === 'dispatch') {
      expect(mapped.dispatch.eventName).toBe('order-status-updated');
      expect(mapped.dispatch.rooms).toEqual([
        `user:${customerObjectId.toHexString()}`,
        ADMIN_OPERATIONS_ROOM,
      ]);
      expect(mapped.dispatch.rooms).not.toContain(DELIVERY_PARTNERS_ROOM);

      const parsed = OrderStatusUpdatedEventPayloadSchema.parse(mapped.dispatch.payload);
      expect(parsed).toEqual({
        eventId: 'evt-order-prep-001',
        orderId: orderObjectId.toHexString(),
        status: 'Preparing',
        version: 2,
        updatedAt: '2026-12-10T10:05:00.000Z',
        emittedAt: '2026-12-10T10:05:01.000Z',
      });
      expect(Object.keys(mapped.dispatch.payload)).toEqual([
        'eventId',
        'orderId',
        'status',
        'version',
        'updatedAt',
        'emittedAt',
      ]);
    }

    const ignoredFuture = mapOutboxEventToSocketDispatch({
      ...outboxEvent,
      eventType: 'dispatch.offer.created',
    });
    expect(ignoredFuture).toEqual({ kind: 'ignore', reason: 'STAGE_NOT_ACTIVE' });

    const ignoredCatalog = mapOutboxEventToSocketDispatch({
      ...outboxEvent,
      eventType: 'catalog.item.updated',
    });
    expect(ignoredCatalog).toEqual({ kind: 'ignore', reason: 'NON_SOCKET_EVENT_TYPE' });
  });

  it('converges client order state across duplicates, out-of-order stale events, version gaps, and slow REST fetches', () => {
    const orderId = new Types.ObjectId().toHexString();
    const initial = createOrderTrackingState({
      orderId,
      status: 'Confirmed',
      version: 1,
      updatedAt: '2026-12-10T10:00:00.000Z',
    });

    // Next contiguous version applies and requests REST allowedActions sync
    const step1 = applyRealtimeOrderEventToState(initial, {
      eventId: 'evt-v2',
      orderId,
      status: 'Preparing',
      version: 2,
      updatedAt: '2026-12-10T10:01:00.000Z',
      emittedAt: '2026-12-10T10:01:00.100Z',
    });
    expect(step1.applied).toBe(true);
    expect(step1.state.status).toBe('Preparing');
    expect(step1.state.version).toBe(2);
    expect(step1.state.needsAllowedActionsRefresh).toBe(true);

    // Duplicate eventId ignored with no state change
    const dup = applyRealtimeOrderEventToState(step1.state, {
      eventId: 'evt-v2',
      orderId,
      status: 'Preparing',
      version: 2,
      updatedAt: '2026-12-10T10:01:00.000Z',
      emittedAt: '2026-12-10T10:01:05.000Z',
    });
    expect(dup.applied).toBe(false);
    expect(dup.reason).toBe('duplicate_event_id');

    // Older version ignored
    const stale = applyRealtimeOrderEventToState(step1.state, {
      eventId: 'evt-v1-late',
      orderId,
      status: 'Confirmed',
      version: 1,
      updatedAt: '2026-12-10T10:00:00.000Z',
      emittedAt: '2026-12-10T10:01:06.000Z',
    });
    expect(stale.applied).toBe(false);
    expect(stale.reason).toBe('stale_or_duplicate_version');

    // Version gap detected (v2 -> v4 without v3) triggers snapshot recovery
    const gap = applyRealtimeOrderEventToState(step1.state, {
      eventId: 'evt-v4',
      orderId,
      status: 'Cancelled',
      version: 4,
      updatedAt: '2026-12-10T10:03:00.000Z',
      emittedAt: '2026-12-10T10:03:00.100Z',
    });
    expect(gap.applied).toBe(false);
    expect(gap.gapDetected).toBe(true);
    expect(gap.reason).toBe('version_gap');
    expect(gap.state.needsSnapshotRecovery).toBe(true);

    // Slow REST snapshot recovery while buffered event arrives:
    // Case A: REST returns v2 while buffered socket event is v3 -> converges cleanly to v3
    const recoveredWithBuffer = reconcileRestSnapshotWithBufferedEvents({
      restSnapshot: {
        orderId,
        status: 'Preparing',
        version: 2,
        updatedAt: '2026-12-10T10:01:00.000Z',
      },
      currentState: initial,
      bufferedEvents: [
        {
          eventId: 'evt-v3',
          orderId,
          status: 'ReadyForPickup',
          version: 3,
          updatedAt: '2026-12-10T10:02:00.000Z',
          emittedAt: '2026-12-10T10:02:00.100Z',
        },
      ],
    });
    expect(recoveredWithBuffer.acceptedRestSnapshot).toBe(true);
    expect(recoveredWithBuffer.replayedCount).toBe(1);
    expect(recoveredWithBuffer.state.status).toBe('ReadyForPickup');
    expect(recoveredWithBuffer.state.version).toBe(3);

    // Case B: Current client already accepted v3; older REST v2 NEVER overwrites newer state
    const staleRestRejected = reconcileRestSnapshotWithBufferedEvents({
      restSnapshot: {
        orderId,
        status: 'Preparing',
        version: 2,
        updatedAt: '2026-12-10T10:01:00.000Z',
      },
      currentState: recoveredWithBuffer.state,
      bufferedEvents: [],
    });
    expect(staleRestRejected.acceptedRestSnapshot).toBe(false);
    expect(staleRestRejected.state.status).toBe('ReadyForPickup');
    expect(staleRestRejected.state.version).toBe(3);

    // Bounded reconnect backoff and seenEventIds ring buffer
    const delay = computeReconnectDelayMs(4, { randomFn: () => 0.5 });
    expect(delay).toBeGreaterThanOrEqual(250);
    expect(delay).toBeLessThanOrEqual(15_000);

    let ring: string[] = [];
    for (let i = 0; i < MAX_RETAINED_SOCKET_EVENT_IDS + 10; i++) {
      ring = appendBoundedEventId(ring, `evt-${i}`);
    }
    expect(ring).toHaveLength(MAX_RETAINED_SOCKET_EVENT_IDS);
    expect(ring[0]).toBe('evt-10');
  });
});
