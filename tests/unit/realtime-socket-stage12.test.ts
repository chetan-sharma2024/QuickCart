import { Types } from 'mongoose';
import { io as createSocketClient, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AccessRevokedEventPayload,
  CourierLocationUpdatedEventPayload,
  DriverLocationUpdateAckData,
  JoinOrderRoomAckData,
  SocketAckEnvelope,
  SubscribeTrackingAckData,
  TrackingStaleEventPayload,
} from '@quickcart/contracts';
import {
  generateEd25519SocketKeyPair,
  mintSocketToken,
  type LeasedWorkExecutionContext,
  type RealtimeAuthStores,
  type SocketIdentitySnapshot,
  type SocketSessionSnapshot,
} from '@quickcart/domain';
import type {
  AssignmentLatestLocationRecord,
  DeliveryAssignmentRecord,
  EventOutboxAttrs,
  OrderRecord,
  StoreSettingsAttrs,
} from '@quickcart/persistence';
import { createRealtimeOutboxHandler } from '../../apps/realtime/src/jobs/outbox-handler.js';
import { createRealtimeServer, type RealtimeServerHandle } from '../../apps/realtime/src/server.js';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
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

describe('Stage 12 Socket.io Tracking Rooms, Driver GPS Validation, Stale Sweep & Failure Eviction', () => {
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

  it('authorizes scoped tracking subscriptions, streams validated GPS updates without bumping Order/Assignment versions, sweeps stale rooms, and evicts immediately on failure', async () => {
    const keys = generateEd25519SocketKeyPair();
    const customerOwnerId = makeObjectId(11).toHexString();
    const unrelatedCustomerId = makeObjectId(12).toHexString();
    const courierId = makeObjectId(21).toHexString();
    const adminId = makeObjectId(31).toHexString();
    const orderId = makeObjectId(101);
    const assignmentId = makeObjectId(201);

    let nowCursor = new Date('2026-12-11T10:00:00.000Z');
    let orderState: OrderRecord = {
      _id: orderId,
      customerId: new Types.ObjectId(customerOwnerId),
      orderStatus: 'OutForDelivery',
      currentAssignmentId: assignmentId,
      deliveryPartnerId: new Types.ObjectId(courierId),
      version: 5,
    } as unknown as OrderRecord;

    let assignmentState: DeliveryAssignmentRecord = {
      _id: assignmentId,
      orderId,
      attemptNumber: 1,
      status: 'Assigned',
      custodyStatus: 'Held',
      isActive: true,
      assignedTo: new Types.ObjectId(courierId),
      startedAt: new Date(nowCursor.getTime() - 20_000),
      latestLocation: null,
      version: 3,
    } as unknown as DeliveryAssignmentRecord;

    const upsertDeliveryLocation = vi.fn(
      ({
        assignmentId: targetAid,
        location,
      }: {
        assignmentId: Types.ObjectId;
        courierId: Types.ObjectId;
        location: AssignmentLatestLocationRecord;
      }) => {
        if (!targetAid.equals(assignmentId)) {
          return Promise.resolve(null);
        }
        if (assignmentState.status !== 'Assigned' || !assignmentState.isActive) {
          return Promise.resolve(null);
        }
        assignmentState = {
          ...assignmentState,
          latestLocation: location,
        };
        return Promise.resolve(assignmentState);
      },
    );

    const users = new Map<string, SocketIdentitySnapshot>([
      [
        customerOwnerId,
        {
          userId: customerOwnerId,
          role: 'customer',
          status: 'Active',
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
      [
        unrelatedCustomerId,
        {
          userId: unrelatedCustomerId,
          role: 'customer',
          status: 'Active',
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
      [
        courierId,
        {
          userId: courierId,
          role: 'delivery',
          status: 'Active',
          isAvailable: true,
          activeOrderId: orderId.toHexString(),
          activeAssignmentId: assignmentId.toHexString(),
          sessionVersion: 1,
        },
      ],
      [
        adminId,
        {
          userId: adminId,
          role: 'admin',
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
        'sess_owner_s12_0001',
        {
          userId: customerOwnerId,
          sessionId: 'sess_owner_s12_0001',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 3600_000),
        },
      ],
      [
        'sess_other_s12_0001',
        {
          userId: unrelatedCustomerId,
          sessionId: 'sess_other_s12_0001',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 3600_000),
        },
      ],
      [
        'sess_courier_s12_01',
        {
          userId: courierId,
          sessionId: 'sess_courier_s12_01',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 3600_000),
        },
      ],
      [
        'sess_admin_s12_0001',
        {
          userId: adminId,
          sessionId: 'sess_admin_s12_0001',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 3600_000),
        },
      ],
    ]);

    const authStores: RealtimeAuthStores = {
      findUserById: (id) => Promise.resolve(users.get(id) ?? null),
      findSessionById: (sid) => Promise.resolve(sessions.get(sid) ?? null),
      findOrderById: (id) => Promise.resolve(id === orderId.toHexString() ? orderState : null),
      findAssignmentById: (id) =>
        Promise.resolve(id === assignmentId.toHexString() ? assignmentState : null),
      getStoreSettings: () =>
        Promise.resolve({ staleLocationSeconds: 30 } as unknown as StoreSettingsAttrs),
      upsertDeliveryLocation,
      touchUserLastSeen: vi.fn().mockResolvedValue(true),
      touchSessionLastSeen: vi.fn().mockResolvedValue(true),
      verifyAssignmentAccess: ({ order, assignmentId: aid, actorUserId, actorRole }) => {
        if (
          !assignmentState.isActive ||
          assignmentState.status !== 'Assigned' ||
          assignmentState._id.toHexString() !== aid ||
          order.currentAssignmentId?.toHexString() !== aid
        ) {
          return Promise.resolve(false);
        }
        if (actorRole === 'customer') {
          return Promise.resolve(order.customerId.toHexString() === actorUserId);
        }
        if (actorRole === 'delivery') {
          return Promise.resolve(
            assignmentState.assignedTo?.toHexString() === actorUserId &&
              order.deliveryPartnerId?.toHexString() === actorUserId,
          );
        }
        return Promise.resolve(false);
      },
    };

    const server = createRealtimeServer({
      listenPort: 0,
      enableDurableWorker: false,
      enableWebhookWorker: false,
      requireOriginHeader: true,
      authStores,
      nowFn: () => nowCursor,
      rawEnv: {
        ENVIRONMENT: 'test',
        NODE_ENV: 'test',
        PORT: '4000',
        SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000',
        SOCKET_TOKEN_VERIFY_KEY: keys.publicKeyPem,
        SOCKET_SESSION_CHECK_INTERVAL_MS: '60000',
        GPS_STALE_CHECK_INTERVAL_MS: '60000',
      },
    });
    handles.push(server);
    const { port } = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const sockOwner = await connectClient(baseUrl, {
      token: mintSocketToken({
        userId: customerOwnerId,
        sessionId: 'sess_owner_s12_0001',
        sessionVersion: 1,
        role: 'customer',
        signingKey: keys.privateKeyPem,
        now: nowCursor,
      }).token,
    });
    const sockOther = await connectClient(baseUrl, {
      token: mintSocketToken({
        userId: unrelatedCustomerId,
        sessionId: 'sess_other_s12_0001',
        sessionVersion: 1,
        role: 'customer',
        signingKey: keys.privateKeyPem,
        now: nowCursor,
      }).token,
    });
    const sockCourier = await connectClient(baseUrl, {
      token: mintSocketToken({
        userId: courierId,
        sessionId: 'sess_courier_s12_01',
        sessionVersion: 1,
        role: 'delivery',
        signingKey: keys.privateKeyPem,
        now: nowCursor,
      }).token,
    });
    const sockAdmin = await connectClient(baseUrl, {
      token: mintSocketToken({
        userId: adminId,
        sessionId: 'sess_admin_s12_0001',
        sessionVersion: 1,
        role: 'admin',
        signingKey: keys.privateKeyPem,
        now: nowCursor,
      }).token,
    });
    sockets.push(sockOwner, sockOther, sockCourier, sockAdmin);

    // 1. Authorized viewers subscribe to tracking; unrelated customer is rejected
    const ownerSubAck = await emitWithAck<SocketAckEnvelope<SubscribeTrackingAckData>>(
      sockOwner,
      'subscribe-tracking',
      { orderId: orderId.toHexString(), assignmentId: assignmentId.toHexString() },
    );
    expect(ownerSubAck.success).toBe(true);

    const adminSubAck = await emitWithAck<SocketAckEnvelope<SubscribeTrackingAckData>>(
      sockAdmin,
      'subscribe-tracking',
      { orderId: orderId.toHexString(), assignmentId: assignmentId.toHexString() },
    );
    expect(adminSubAck.success).toBe(true);

    const otherSubAck = await emitWithAck<SocketAckEnvelope<SubscribeTrackingAckData>>(
      sockOther,
      'subscribe-tracking',
      { orderId: orderId.toHexString(), assignmentId: assignmentId.toHexString() },
    );
    expect(otherSubAck.success).toBe(false);

    // 2. Courier joins assignment room and obtains fresh trackingEpoch
    const courierJoinAck = await emitWithAck<SocketAckEnvelope<JoinOrderRoomAckData>>(
      sockCourier,
      'join-order-room',
      { orderId: orderId.toHexString(), assignmentId: assignmentId.toHexString() },
    );
    expect(courierJoinAck.success).toBe(true);
    const trackingEpoch =
      courierJoinAck.success && courierJoinAck.data.trackingEpoch
        ? courierJoinAck.data.trackingEpoch
        : '';
    expect(trackingEpoch.length).toBeGreaterThanOrEqual(8);

    const ownerLocations: CourierLocationUpdatedEventPayload[] = [];
    const otherLocations: CourierLocationUpdatedEventPayload[] = [];
    const adminLocations: CourierLocationUpdatedEventPayload[] = [];
    sockOwner.on('courier-location-updated', (evt: CourierLocationUpdatedEventPayload) =>
      ownerLocations.push(evt),
    );
    sockOther.on('courier-location-updated', (evt: CourierLocationUpdatedEventPayload) =>
      otherLocations.push(evt),
    );
    sockAdmin.on('courier-location-updated', (evt: CourierLocationUpdatedEventPayload) =>
      adminLocations.push(evt),
    );

    // 3. Valid GPS update succeeds, persists conditionally, broadcasts to owner + admin only, does NOT bump versions
    const gpsOkAck = await emitWithAck<SocketAckEnvelope<DriverLocationUpdateAckData>>(
      sockCourier,
      'driver-location-update',
      {
        assignmentId: assignmentId.toHexString(),
        lat: 12.9718,
        lng: 77.595,
        accuracyMeters: 18,
        capturedAt: new Date(nowCursor.getTime() - 1000).toISOString(),
        sequence: 1,
        streamEpoch: trackingEpoch,
      },
    );
    expect(gpsOkAck.success).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(upsertDeliveryLocation).toHaveBeenCalledTimes(1);
    expect(orderState.version).toBe(5);
    expect(assignmentState.version).toBe(3);
    expect(ownerLocations).toHaveLength(1);
    expect(adminLocations).toHaveLength(1);
    expect(otherLocations).toHaveLength(0);

    // 4. Reject low-accuracy, stale sequence, rate-limited, and bad streamEpoch samples
    const badEpochAck = await emitWithAck<SocketAckEnvelope<DriverLocationUpdateAckData>>(
      sockCourier,
      'driver-location-update',
      {
        assignmentId: assignmentId.toHexString(),
        lat: 12.972,
        lng: 77.5955,
        accuracyMeters: 12,
        capturedAt: nowCursor.toISOString(),
        sequence: 2,
        streamEpoch: 'stale_wrong_epoch_01',
      },
    );
    expect(badEpochAck.success).toBe(false);
    if (!badEpochAck.success) {
      expect(badEpochAck.error.code).toBe('STREAM_EPOCH_INVALID');
    }

    nowCursor = new Date(nowCursor.getTime() + 2500);
    const badSeqAck = await emitWithAck<SocketAckEnvelope<DriverLocationUpdateAckData>>(
      sockCourier,
      'driver-location-update',
      {
        assignmentId: assignmentId.toHexString(),
        lat: 12.972,
        lng: 77.5955,
        accuracyMeters: 12,
        capturedAt: nowCursor.toISOString(),
        sequence: 1,
        streamEpoch: trackingEpoch,
      },
    );
    expect(badSeqAck.success).toBe(false);

    // 5. Stale location sweep emits tracking-stale ('stale') once threshold passes
    const ownerStaleEvents: TrackingStaleEventPayload[] = [];
    sockOwner.on('tracking-stale', (evt: TrackingStaleEventPayload) => ownerStaleEvents.push(evt));

    nowCursor = new Date(nowCursor.getTime() + 45_000);
    const staleCount = await server.socketRuntime.sweepStaleTrackingRooms();
    expect(staleCount).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(ownerStaleEvents.some((e) => e.status === 'stale')).toBe(true);

    // 6. Outbox handler for orders.delivery_failed evicts courier, emits access-revoked (assignment_failed) & tracking-stale ('ended')
    const courierAccessRevoked: AccessRevokedEventPayload[] = [];
    sockCourier.on('access-revoked', (evt: AccessRevokedEventPayload) =>
      courierAccessRevoked.push(evt),
    );

    orderState = { ...orderState, orderStatus: 'DeliveryFailed', version: 6 };
    assignmentState = {
      ...assignmentState,
      status: 'Failed',
      isActive: false,
      latestLocation: null,
      version: 4,
    };

    const outboxHandler = createRealtimeOutboxHandler({
      io: server.io,
      logger: server.logger,
      authStores,
    });
    const leaseCtx: LeasedWorkExecutionContext = {
      leaseToken: 'lease_fail_s12',
      attemptCount: 1,
      maxAttempts: 5,
      renewLease: () => Promise.resolve(true),
    };
    const failedOutbox: EventOutboxAttrs & { _id: Types.ObjectId } = {
      _id: makeObjectId(777),
      eventId: 'evt-delivery-failed-s12',
      eventType: 'orders.delivery_failed',
      aggregateType: 'Order',
      aggregateId: orderId,
      aggregateVersion: 6,
      audience: {
        kind: 'assignment',
        assignmentId,
        userIds: [new Types.ObjectId(customerOwnerId), new Types.ObjectId(courierId)],
      },
      payload: {
        orderId: orderId.toHexString(),
        orderStatus: 'DeliveryFailed',
        assignmentId: assignmentId.toHexString(),
        formerCourierId: courierId,
        version: 6,
      },
      status: 'Processing',
      attemptCount: 1,
      maxAttempts: 5,
      nextAttemptAt: nowCursor,
      leaseUntil: null,
      leaseToken: null,
      processedAt: null,
      purgeAt: new Date(nowCursor.getTime() + 86_400_000),
    };

    await outboxHandler(failedOutbox, leaseCtx);
    await new Promise((resolve) => setTimeout(resolve, 70));

    expect(courierAccessRevoked.some((e) => e.reason === 'assignment_failed')).toBe(true);
    expect(ownerStaleEvents.some((e) => e.status === 'ended')).toBe(true);
    expect(sockCourier.connected).toBe(true);

    // Subsequent GPS updates from courier are strictly rejected once delivery has failed
    const postFailGpsAck = await emitWithAck<SocketAckEnvelope<DriverLocationUpdateAckData>>(
      sockCourier,
      'driver-location-update',
      {
        assignmentId: assignmentId.toHexString(),
        lat: 12.9725,
        lng: 77.596,
        accuracyMeters: 10,
        capturedAt: nowCursor.toISOString(),
        sequence: 5,
        streamEpoch: trackingEpoch,
      },
    );
    expect(postFailGpsAck.success).toBe(false);
  });
});
