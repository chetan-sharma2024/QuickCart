import { Types } from 'mongoose';
import { io as createSocketClient, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DeliveryOfferDtoSchema,
  STAGE_11_COLLECTION_NAMES,
  computeDispatchCommandPayloadHash,
  type AccessRevokedEventPayload,
  type AssignmentRevokedEventPayload,
  type JoinOrderRoomAckData,
  type NewDeliveryRequestEventPayload,
  type OrderStatusUpdatedEventPayload,
  type SocketAckEnvelope,
  type SocketHeartbeatAckData,
} from '@quickcart/contracts';
import {
  computeDispatchFilterDigest,
  computeOrderItemCount,
  decodeAdminDispatchCursor,
  decodeOfferCursor,
  deriveDispatchAllowedActions,
  encodeAdminDispatchCursor,
  encodeOfferCursor,
  evaluateAdminDispatchRule,
  evaluateAdminRevokeRule,
  evaluateCourierOperationalEligibility,
  evaluateOfferClaimability,
  formatCoarseArea,
  generateEd25519SocketKeyPair,
  mapOutboxEventToSocketDispatch,
  mintSocketToken,
  toAdminDispatchEntryDto,
  toDeliveryOfferDto,
  type DispatchAssignmentLike,
  type DispatchOrderLike,
  type LeasedWorkExecutionContext,
  type RealtimeAuthStores,
  type SocketIdentitySnapshot,
  type SocketSessionSnapshot,
} from '@quickcart/domain';
import {
  getStage11IndexManifest,
  type DeliveryAssignmentRecord,
  type EventOutboxAttrs,
  type OrderRecord,
} from '@quickcart/persistence';
import { createRealtimeOutboxHandler } from '../../apps/realtime/src/jobs/outbox-handler.js';
import { createRealtimeServer, type RealtimeServerHandle } from '../../apps/realtime/src/server.js';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

function makeOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  const now = new Date('2026-12-10T08:00:00.000Z');
  return {
    _id: makeObjectId(100),
    orderNumber: 'QC-20261210-DISP',
    customerId: makeObjectId(10),
    customerName: 'Kavya Nair',
    contactPhone: '+919876543210',
    deliveryAddress: {
      line1: '42 MG Road Secret Flat',
      line2: 'Apt 9B',
      landmark: 'Near Metro Gate 2',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      deliveryInstructions: 'Call at gate',
    },
    deliveryLocation: { type: 'Point', coordinates: [77.6011, 12.9716] },
    serviceability: { distanceMeters: 1250, radiusMeters: 5000 },
    idempotencyKey: 'secret-order-idem-key-01',
    payloadHash: 'secret-payload-hash',
    quoteFingerprint: 'secret-quote-fingerprint',
    settingsVersion: 3,
    currency: 'INR',
    timeZone: 'Asia/Kolkata',
    orderStatus: 'ReadyForPickup',
    paymentMethod: 'cod',
    paymentStatus: 'Pending',
    items: [
      {
        productId: makeObjectId(1),
        sku: 'MILK-1L',
        name: 'Organic Milk 1L',
        unit: '1 L',
        imagePublicId: 'quickcart/milk',
        imageUrl: 'https://res.cloudinary.com/quickcart/image/upload/v1/milk.png',
        unitPriceMinor: 7500,
        quantity: 2,
        lineTotalMinor: 15000,
      },
      {
        productId: makeObjectId(2),
        sku: 'BREAD-01',
        name: 'Whole Wheat Bread',
        unit: '400 g',
        imagePublicId: 'quickcart/bread',
        imageUrl: 'https://res.cloudinary.com/quickcart/image/upload/v1/bread.png',
        unitPriceMinor: 5000,
        quantity: 1,
        lineTotalMinor: 5000,
      },
    ],
    pricing: {
      subtotalMinor: 20000,
      deliveryFeeMinor: 2500,
      taxMinor: 0,
      totalMinor: 22500,
      minimumSubtotalMinor: 10000,
      freeDeliveryThresholdMinor: 50000,
      qualifiesForFreeDelivery: false,
      taxPolicyVersion: null,
    },
    reservationId: makeObjectId(200),
    reservationExpiresAt: new Date(now.getTime() + 15 * 60_000),
    paymentAttemptId: makeObjectId(300),
    primaryPaymentAttemptId: null,
    currentAssignmentId: null,
    deliveryPartnerId: null,
    courierPayoutMinor: 4500,
    cancellationReason: null,
    cancelledBy: null,
    placedAt: now,
    confirmedAt: now,
    preparingAt: now,
    readyForPickupAt: now,
    assignedAt: null,
    pickedUpAt: null,
    outForDeliveryAt: null,
    deliveredAt: null,
    cancelledAt: null,
    version: 3,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeAssignment(
  overrides: Partial<DeliveryAssignmentRecord> = {},
): DeliveryAssignmentRecord {
  const now = new Date('2026-12-10T08:05:00.000Z');
  return {
    _id: makeObjectId(900),
    orderId: makeObjectId(100),
    attemptNumber: 1,
    status: 'Open',
    custodyStatus: 'None',
    isActive: true,
    dispatchedBy: makeObjectId(99),
    assignedTo: null,
    payoutMinor: 4500,
    currency: 'INR',
    broadcastedAt: now,
    expiresAt: new Date(now.getTime() + 5 * 60_000),
    acceptedAt: null,
    pickedUpAt: null,
    startedAt: null,
    completedAt: null,
    expiredAt: null,
    cancelledAt: null,
    failedAt: null,
    latestLocation: null,
    version: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function connectClient(url: string, options: { token: string; origin?: string }): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createSocketClient(url, {
      path: '/socket.io',
      transports: ['websocket'],
      autoConnect: false,
      reconnection: false,
      timeout: 3000,
      auth: { token: options.token },
      extraHeaders: {
        Origin: options.origin ?? 'http://localhost:3000',
      },
    });

    const timer = setTimeout(() => {
      socket.disconnect();
      reject(new Error('Timed out waiting for socket connect'));
    }, 3000);

    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.disconnect();
      reject(err);
    });
    socket.connect();
  });
}

function emitWithAck<T>(socket: Socket, eventName: string, payload: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    socket.timeout(3000).emit(eventName, payload, (err: Error | null, response: T) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(response);
    });
  });
}

describe('Stage 11 Dispatch pure rules, non-PII DTOs, cursors, migrations & Socket.io offer/revoke isolation', () => {
  const handles: RealtimeServerHandle[] = [];
  const sockets: Socket[] = [];

  afterEach(async () => {
    while (sockets.length > 0) {
      sockets.pop()?.disconnect();
    }
    while (handles.length > 0) {
      await handles.pop()?.shutdown('TEST_TEARDOWN');
    }
  });

  it('evaluates admin dispatch & pre-pickup revocation rules cleanly', () => {
    const now = new Date('2026-12-10T08:06:00.000Z');
    const orderId = makeObjectId(100);
    const assignmentId = makeObjectId(900);
    const readyOrder: DispatchOrderLike = {
      _id: orderId,
      orderStatus: 'ReadyForPickup',
      currentAssignmentId: null,
      deliveryPartnerId: null,
    };
    expect(evaluateAdminDispatchRule(readyOrder, null)).toEqual({ allowed: true });

    const preparingOrder: DispatchOrderLike = {
      _id: orderId,
      orderStatus: 'Preparing',
      currentAssignmentId: null,
      deliveryPartnerId: null,
    };
    expect(evaluateAdminDispatchRule(preparingOrder, null)).toMatchObject({
      allowed: false,
      code: 'INVALID_TRANSITION',
    });

    const liveOpenOffer: DispatchAssignmentLike = {
      _id: assignmentId,
      orderId,
      status: 'Open',
      custodyStatus: 'None',
      isActive: true,
      assignedTo: null,
      expiresAt: new Date(now.getTime() + 60_000),
    };
    expect(
      evaluateAdminDispatchRule(
        {
          _id: orderId,
          orderStatus: 'ReadyForPickup',
          currentAssignmentId: assignmentId,
          deliveryPartnerId: null,
        },
        liveOpenOffer,
      ),
    ).toMatchObject({
      allowed: false,
      code: 'ACTIVE_ASSIGNMENT_EXISTS',
    });

    // Once expired offer is cleared from order, redispatch is allowed
    expect(
      evaluateAdminDispatchRule(
        {
          _id: orderId,
          orderStatus: 'ReadyForPickup',
          currentAssignmentId: null,
          deliveryPartnerId: null,
        },
        null,
      ),
    ).toEqual({ allowed: true });

    // Pre-pickup revocation allowed on Open & Assigned, blocked on PickedUp / Custody Held
    expect(
      evaluateAdminRevokeRule(
        {
          _id: orderId,
          orderStatus: 'ReadyForPickup',
          currentAssignmentId: assignmentId,
          deliveryPartnerId: null,
        },
        liveOpenOffer,
      ),
    ).toEqual({ allowed: true });
    expect(
      evaluateAdminRevokeRule(
        {
          _id: orderId,
          orderStatus: 'Assigned',
          currentAssignmentId: assignmentId,
          deliveryPartnerId: makeObjectId(77),
        },
        {
          _id: assignmentId,
          orderId,
          status: 'Assigned',
          custodyStatus: 'None',
          isActive: true,
          assignedTo: makeObjectId(77),
          expiresAt: new Date(now.getTime() + 60_000),
        },
      ),
    ).toEqual({ allowed: true });

    expect(
      evaluateAdminRevokeRule(
        {
          _id: orderId,
          orderStatus: 'PickedUp',
          currentAssignmentId: assignmentId,
          deliveryPartnerId: makeObjectId(77),
        },
        {
          _id: assignmentId,
          orderId,
          status: 'Assigned',
          custodyStatus: 'Held',
          isActive: true,
          assignedTo: makeObjectId(77),
          expiresAt: new Date(now.getTime() + 60_000),
        },
      ),
    ).toMatchObject({
      allowed: false,
      code: 'CUSTODY_HELD',
    });
  });

  it('evaluates courier eligibility and offer claimability accurately', () => {
    const now = new Date('2026-12-10T08:06:00.000Z');
    const baseCourier = {
      role: 'delivery' as const,
      status: 'Active' as const,
      emailVerifiedAt: now,
      phoneVerifiedAt: now,
      isAvailable: true,
      lastSeenAt: new Date(now.getTime() - 10_000),
      activeOrderId: null,
      activeAssignmentId: null,
    };

    expect(
      evaluateCourierOperationalEligibility({
        courier: baseCourier,
        now,
        heartbeatCutoffSeconds: 90,
      }),
    ).toEqual({ eligible: true, isOnline: true });

    expect(
      evaluateCourierOperationalEligibility({
        courier: { ...baseCourier, isAvailable: false },
        now,
        heartbeatCutoffSeconds: 90,
      }),
    ).toMatchObject({ eligible: false, code: 'COURIER_INELIGIBLE' });

    expect(
      evaluateCourierOperationalEligibility({
        courier: { ...baseCourier, lastSeenAt: new Date(now.getTime() - 120_000) },
        now,
        heartbeatCutoffSeconds: 90,
      }),
    ).toMatchObject({ eligible: false, code: 'COURIER_INELIGIBLE' });

    expect(
      evaluateCourierOperationalEligibility({
        courier: {
          ...baseCourier,
          activeOrderId: makeObjectId(1),
          activeAssignmentId: makeObjectId(2),
        },
        now,
        heartbeatCutoffSeconds: 90,
      }),
    ).toMatchObject({ eligible: false, code: 'COURIER_BUSY' });

    const order = makeOrder({ currentAssignmentId: makeObjectId(900) });
    const openAssignment = makeAssignment({
      _id: makeObjectId(900),
      expiresAt: new Date(now.getTime() + 60_000),
    });
    expect(evaluateOfferClaimability({ assignment: openAssignment, order, now })).toEqual({
      allowed: true,
    });

    expect(
      evaluateOfferClaimability({
        assignment: { ...openAssignment, status: 'Assigned', assignedTo: makeObjectId(55) },
        order,
        now,
      }),
    ).toMatchObject({ allowed: false, code: 'ASSIGNMENT_TAKEN' });

    expect(
      evaluateOfferClaimability({
        assignment: { ...openAssignment, status: 'Cancelled', isActive: false },
        order,
        now,
      }),
    ).toMatchObject({ allowed: false, code: 'ASSIGNMENT_REVOKED' });

    expect(
      evaluateOfferClaimability({
        assignment: { ...openAssignment, expiresAt: new Date(now.getTime() - 1000) },
        order,
        now,
      }),
    ).toMatchObject({ allowed: false, code: 'OFFER_EXPIRED' });
  });

  it('builds strictly non-PII DeliveryOfferDto and computes AdminDispatchEntryDto allowedActions', () => {
    const assignmentId = makeObjectId(900);
    const order = makeOrder({ currentAssignmentId: assignmentId });
    const assignment = makeAssignment({ _id: assignmentId, orderId: order._id });

    expect(formatCoarseArea(order)).toBe('Bengaluru, Karnataka');
    expect(computeOrderItemCount(order)).toBe(3);

    const offer = DeliveryOfferDtoSchema.parse(toDeliveryOfferDto(assignment, order));
    const serializedOffer = JSON.stringify(offer);
    expect(serializedOffer).not.toContain('42 MG Road Secret Flat');
    expect(serializedOffer).not.toContain('+919876543210');
    expect(serializedOffer).not.toContain('Kavya Nair');
    expect(serializedOffer).not.toContain('77.6011');
    expect(offer).toEqual({
      id: assignment._id.toHexString(),
      orderId: order._id.toHexString(),
      orderNumber: 'QC-20261210-DISP',
      attemptNumber: 1,
      coarseArea: 'Bengaluru, Karnataka',
      itemCount: 3,
      payoutMinor: 4500,
      currency: 'INR',
      expiresAt: assignment.expiresAt.toISOString(),
      version: 0,
    });

    const entry = toAdminDispatchEntryDto({
      order,
      assignment,
      customerEmail: 'customer@example.com',
      courierName: null,
    });
    expect(entry.allowedActions).toEqual(deriveDispatchAllowedActions(order, assignment));
    expect(entry.allowedActions).toEqual({
      canDispatch: false,
      canRevoke: true,
    });
  });

  it('validates dispatch cursors, filter digests, command hashes, and migration manifests', async () => {
    const id = makeObjectId(55);
    const createdAt = new Date('2026-12-10T08:00:00.000Z');
    const digestA = computeDispatchFilterDigest({ queue: 'open', limit: 20 });
    const digestB = computeDispatchFilterDigest({ queue: 'assigned', limit: 20 });

    const encodedAdmin = encodeAdminDispatchCursor({ createdAt, id }, digestA);
    expect(decodeAdminDispatchCursor(encodedAdmin, digestA)).toEqual({
      createdAtMs: createdAt.getTime(),
      id,
    });
    expect(() => decodeAdminDispatchCursor(encodedAdmin, digestB)).toThrow();

    const expiresAt = new Date('2026-12-10T08:10:00.000Z');
    const encodedOffer = encodeOfferCursor({ expiresAt, id });
    expect(decodeOfferCursor(encodedOffer)).toEqual({
      expiresAtMs: expiresAt.getTime(),
      id,
    });
    expect(() => decodeOfferCursor('not-valid-base64')).toThrow();

    const hashA = await computeDispatchCommandPayloadHash('admin.revoke', id.toHexString(), {
      assignmentId: id.toHexString(),
      reason: '  Courier offline ',
      expectedVersion: 1,
    });
    const hashB = await computeDispatchCommandPayloadHash('admin.revoke', id.toHexString(), {
      assignmentId: id.toHexString(),
      reason: 'Courier offline',
      expectedVersion: 1,
    });
    expect(hashA).toBe(hashB);

    expect(STAGE_11_COLLECTION_NAMES).toEqual(['deliveryassignments', 'assignmentdeclines']);
    const manifest = getStage11IndexManifest();
    expect(manifest).toHaveLength(7);
    expect(manifest.filter((idx) => idx.collection === 'deliveryassignments')).toHaveLength(5);
    expect(manifest.filter((idx) => idx.collection === 'assignmentdeclines')).toHaveLength(2);
  });

  it('maps Stage 11 outbox events cleanly while keeping dispatch.offer.created ignored for Stage 10 parity', () => {
    const now = new Date('2026-12-10T08:10:00.000Z');
    const orderObjId = makeObjectId(100);
    const assignmentObjId = makeObjectId(900);
    const customerObjId = makeObjectId(10);
    const courierObjId = makeObjectId(77);
    const orderId = orderObjId.toHexString();
    const assignmentId = assignmentObjId.toHexString();
    const customerId = customerObjId.toHexString();
    const courierId = courierObjId.toHexString();

    const makeBaseOutbox = (
      overrides: Pick<
        EventOutboxAttrs,
        | 'eventId'
        | 'eventType'
        | 'aggregateType'
        | 'aggregateId'
        | 'aggregateVersion'
        | 'audience'
        | 'payload'
      >,
    ): EventOutboxAttrs => ({
      ...overrides,
      status: 'Processing',
      attemptCount: 1,
      maxAttempts: 5,
      nextAttemptAt: now,
      leaseUntil: null,
      leaseToken: null,
      processedAt: null,
      purgeAt: new Date(now.getTime() + 86_400_000),
    });

    const ignoredLegacy = mapOutboxEventToSocketDispatch(
      makeBaseOutbox({
        eventId: 'legacy-1',
        eventType: 'dispatch.offer.created',
        aggregateType: 'DeliveryAssignment',
        aggregateId: assignmentObjId,
        aggregateVersion: 0,
        audience: { kind: 'role', role: 'delivery' },
        payload: {},
      }),
      now,
    );
    expect(ignoredLegacy).toEqual({ kind: 'ignore', reason: 'STAGE_NOT_ACTIVE' });

    const newOffer = mapOutboxEventToSocketDispatch(
      makeBaseOutbox({
        eventId: 'evt-new-offer-1',
        eventType: 'dispatch.new_delivery_request',
        aggregateType: 'DeliveryAssignment',
        aggregateId: assignmentObjId,
        aggregateVersion: 0,
        audience: { kind: 'role', role: 'delivery' },
        payload: {
          id: assignmentId,
          orderId,
          orderNumber: 'QC-20261210-001',
          attemptNumber: 1,
          coarseArea: 'Bengaluru, Karnataka',
          itemCount: 3,
          payoutMinor: 4500,
          currency: 'INR',
          expiresAt: '2026-12-10T08:15:00.000Z',
          version: 0,
        },
      }),
      now,
    );
    expect(newOffer.kind).toBe('dispatch');
    if (newOffer.kind === 'dispatch' && newOffer.dispatch.eventName === 'new-delivery-request') {
      expect(newOffer.dispatch.rooms).toEqual(['role:delivery_partners']);
      expect(newOffer.dispatch.payload.coarseArea).toBe('Bengaluru, Karnataka');
    }

    const revoked = mapOutboxEventToSocketDispatch(
      makeBaseOutbox({
        eventId: 'evt-revoked-1',
        eventType: 'dispatch.assignment_revoked',
        aggregateType: 'DeliveryAssignment',
        aggregateId: assignmentObjId,
        aggregateVersion: 2,
        audience: { kind: 'assignment', assignmentId: assignmentObjId, userIds: [courierObjId] },
        payload: {
          assignmentId,
          orderId,
          reason: 'Courier delayed',
          revokedAt: now.toISOString(),
          formerCourierId: courierId,
        },
      }),
      now,
    );
    expect(revoked.kind).toBe('dispatch');
    if (revoked.kind === 'dispatch' && revoked.dispatch.eventName === 'assignment-revoked') {
      expect(revoked.dispatch.evictAssignmentAccess).toEqual({
        userId: courierId,
        assignmentId,
        orderId,
      });
      expect(revoked.dispatch.rooms).toContain(`user:${courierId}`);
      expect(revoked.dispatch.rooms).toContain(`assignment:${assignmentId}`);
      expect(revoked.dispatch.rooms).toContain('admin:operations');
    }

    const assigned = mapOutboxEventToSocketDispatch(
      makeBaseOutbox({
        eventId: 'evt-assigned-1',
        eventType: 'orders.assigned',
        aggregateType: 'Order',
        aggregateId: orderObjId,
        aggregateVersion: 4,
        audience: {
          kind: 'assignment',
          assignmentId: assignmentObjId,
          userIds: [customerObjId, courierObjId],
        },
        payload: {
          orderId,
          orderNumber: 'QC-20261210-001',
          orderStatus: 'Assigned',
          assignmentId,
          version: 4,
        },
      }),
      now,
    );
    expect(assigned.kind).toBe('dispatch');
    if (assigned.kind === 'dispatch' && assigned.dispatch.eventName === 'order-status-updated') {
      expect(new Set(assigned.dispatch.rooms)).toEqual(
        new Set([
          `user:${customerId}`,
          `user:${courierId}`,
          `assignment:${assignmentId}`,
          'admin:operations',
        ]),
      );
    }
  });

  it('streams offers only to eligible couriers, supports dynamic heartbeat room sync, and evicts revoked courier assignment access without dropping the socket', async () => {
    const keys = generateEd25519SocketKeyPair();
    const customerId = makeObjectId(11).toHexString();
    const courierEligibleId = makeObjectId(21).toHexString();
    const courierUnavailableId = makeObjectId(22).toHexString();
    const orderId = makeObjectId(100);
    const assignmentId = makeObjectId(900);

    let assignedCourierId: string | null = courierEligibleId;
    let activeAssignmentIdRef: Types.ObjectId | null = assignmentId;

    const users = new Map<string, SocketIdentitySnapshot>([
      [
        customerId,
        {
          userId: customerId,
          role: 'customer',
          status: 'Active',
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
      [
        courierEligibleId,
        {
          userId: courierEligibleId,
          role: 'delivery',
          status: 'Active',
          isAvailable: true,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
      [
        courierUnavailableId,
        {
          userId: courierUnavailableId,
          role: 'delivery',
          status: 'Active',
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
    ]);

    const sessions = new Map<string, SocketSessionSnapshot>([
      [
        'sess_cust_11_stage11',
        {
          userId: customerId,
          sessionId: 'sess_cust_11_stage11',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
      [
        'sess_cour_21_stage11',
        {
          userId: courierEligibleId,
          sessionId: 'sess_cour_21_stage11',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
      [
        'sess_cour_22_stage11',
        {
          userId: courierUnavailableId,
          sessionId: 'sess_cour_22_stage11',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
    ]);

    const authStores: RealtimeAuthStores = {
      findUserById: (id) => Promise.resolve(users.get(id) ?? null),
      findSessionById: (sid) => Promise.resolve(sessions.get(sid) ?? null),
      findOrderById: (id) =>
        Promise.resolve(
          id === orderId.toHexString()
            ? ({
                _id: orderId,
                customerId: new Types.ObjectId(customerId),
                currentAssignmentId: activeAssignmentIdRef,
                deliveryPartnerId: assignedCourierId ? new Types.ObjectId(assignedCourierId) : null,
              } as unknown as OrderRecord)
            : null,
        ),
      verifyAssignmentAccess: ({ order, assignmentId: aid, actorUserId }) =>
        Promise.resolve(
          order._id.equals(orderId) &&
            aid === assignmentId.toHexString() &&
            actorUserId === assignedCourierId &&
            activeAssignmentIdRef?.toHexString() === aid,
        ),
      touchUserLastSeen: vi.fn().mockResolvedValue(true),
      touchSessionLastSeen: vi.fn().mockResolvedValue(true),
    };

    const server = createRealtimeServer({
      listenPort: 0,
      enableDurableWorker: false,
      enableWebhookWorker: false,
      requireOriginHeader: true,
      authStores,
      rawEnv: {
        ENVIRONMENT: 'test',
        NODE_ENV: 'test',
        PORT: '4000',
        SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000',
        SOCKET_TOKEN_VERIFY_KEY: keys.publicKeyPem,
        SOCKET_SESSION_CHECK_INTERVAL_MS: '60000',
      },
    });
    handles.push(server);
    const { port } = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const sockCust = await connectClient(baseUrl, {
      token: mintSocketToken({
        userId: customerId,
        sessionId: 'sess_cust_11_stage11',
        sessionVersion: 1,
        role: 'customer',
        signingKey: keys.privateKeyPem,
      }).token,
    });
    const sockElig = await connectClient(baseUrl, {
      token: mintSocketToken({
        userId: courierEligibleId,
        sessionId: 'sess_cour_21_stage11',
        sessionVersion: 1,
        role: 'delivery',
        signingKey: keys.privateKeyPem,
      }).token,
    });
    const sockUnavail = await connectClient(baseUrl, {
      token: mintSocketToken({
        userId: courierUnavailableId,
        sessionId: 'sess_cour_22_stage11',
        sessionVersion: 1,
        role: 'delivery',
        signingKey: keys.privateKeyPem,
      }).token,
    });
    sockets.push(sockCust, sockElig, sockUnavail);

    const eligibleOffers: NewDeliveryRequestEventPayload[] = [];
    const unavailableOffers: NewDeliveryRequestEventPayload[] = [];
    sockElig.on('new-delivery-request', (evt: NewDeliveryRequestEventPayload) =>
      eligibleOffers.push(evt),
    );
    sockUnavail.on('new-delivery-request', (evt: NewDeliveryRequestEventPayload) =>
      unavailableOffers.push(evt),
    );

    const outboxHandler = createRealtimeOutboxHandler({
      io: server.io,
      logger: server.logger,
      authStores,
    });

    const leaseCtx: LeasedWorkExecutionContext = {
      leaseToken: 'lease_test_token',
      attemptCount: 1,
      maxAttempts: 5,
      renewLease: () => Promise.resolve(true),
    };

    const offerOutbox: EventOutboxAttrs & { _id: Types.ObjectId } = {
      _id: makeObjectId(701),
      eventId: 'evt-offer-broadcast-1',
      eventType: 'dispatch.new_delivery_request',
      aggregateType: 'DeliveryAssignment',
      aggregateId: assignmentId,
      aggregateVersion: 0,
      audience: { kind: 'role', role: 'delivery' },
      payload: {
        id: assignmentId.toHexString(),
        orderId: orderId.toHexString(),
        orderNumber: 'QC-20261210-101',
        attemptNumber: 1,
        coarseArea: 'Bengaluru, Karnataka',
        itemCount: 3,
        payoutMinor: 4500,
        currency: 'INR',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        version: 0,
      },
      status: 'Processing',
      attemptCount: 1,
      maxAttempts: 5,
      nextAttemptAt: new Date(),
      leaseUntil: null,
      leaseToken: null,
      processedAt: null,
      purgeAt: new Date(Date.now() + 86_400_000),
    };

    await outboxHandler(offerOutbox, leaseCtx);
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(eligibleOffers).toHaveLength(1);
    expect(unavailableOffers).toHaveLength(0);

    // Join order/assignment room after claim succeeds
    const joinAck = await emitWithAck<SocketAckEnvelope<JoinOrderRoomAckData>>(
      sockElig,
      'join-order-room',
      { orderId: orderId.toHexString(), assignmentId: assignmentId.toHexString() },
    );
    expect(joinAck.success).toBe(true);

    // Toggle unavailable courier ON -> heartbeat dynamically adds them to role:delivery_partners
    users.set(courierUnavailableId, {
      ...users.get(courierUnavailableId)!,
      isAvailable: true,
    });
    const hbAck = await emitWithAck<SocketAckEnvelope<SocketHeartbeatAckData>>(
      sockUnavail,
      'heartbeat',
      {},
    );
    expect(hbAck.success).toBe(true);
    if (hbAck.success) {
      expect(hbAck.data.eligibleToClaim).toBe(true);
    }

    // Revoke assignment before pickup -> former courier receives assignment-revoked & access-revoked(scope:assignment),
    // is evicted from assignment room, and keeps their socket open!
    const revokedEvents: AssignmentRevokedEventPayload[] = [];
    const accessRevokedEvents: AccessRevokedEventPayload[] = [];
    const postRevokeOrderUpdates: OrderStatusUpdatedEventPayload[] = [];
    sockElig.on('assignment-revoked', (evt: AssignmentRevokedEventPayload) =>
      revokedEvents.push(evt),
    );
    sockElig.on('access-revoked', (evt: AccessRevokedEventPayload) =>
      accessRevokedEvents.push(evt),
    );
    sockElig.on('order-status-updated', (evt: OrderStatusUpdatedEventPayload) =>
      postRevokeOrderUpdates.push(evt),
    );

    assignedCourierId = null;
    activeAssignmentIdRef = null;

    await outboxHandler(
      {
        ...offerOutbox,
        _id: makeObjectId(702),
        eventId: 'evt-revoked-2',
        eventType: 'dispatch.assignment_revoked',
        aggregateVersion: 2,
        audience: {
          kind: 'assignment',
          assignmentId,
          userIds: [new Types.ObjectId(courierEligibleId)],
        },
        payload: {
          assignmentId: assignmentId.toHexString(),
          orderId: orderId.toHexString(),
          reason: 'Courier reassigned before pickup',
          revokedAt: new Date().toISOString(),
          formerCourierId: courierEligibleId,
        },
      },
      leaseCtx,
    );
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(revokedEvents).toHaveLength(1);
    expect(accessRevokedEvents).toHaveLength(1);
    expect(accessRevokedEvents[0]?.scope).toBe('assignment');
    expect(accessRevokedEvents[0]?.reason).toBe('assignment_revoked');
    expect(sockElig.connected).toBe(true);

    // Subsequent event on assignment:{id} must NOT reach former courier
    await outboxHandler(
      {
        ...offerOutbox,
        _id: makeObjectId(703),
        eventId: 'evt-order-later-3',
        eventType: 'orders.preparing',
        aggregateType: 'Order',
        aggregateId: orderId,
        aggregateVersion: 5,
        audience: {
          kind: 'assignment',
          assignmentId,
          userIds: [new Types.ObjectId(customerId)],
        },
        payload: {
          orderId: orderId.toHexString(),
          orderNumber: 'QC-20261210-101',
          orderStatus: 'ReadyForPickup',
          version: 5,
        },
      },
      leaseCtx,
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(postRevokeOrderUpdates).toHaveLength(0);
  });
});
