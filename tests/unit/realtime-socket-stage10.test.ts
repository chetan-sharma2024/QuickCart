import { Types } from 'mongoose';
import { io as createSocketClient, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AccessRevokedEventPayload,
  JoinOrderRoomAckData,
  OrderStatusUpdatedEventPayload,
  SocketAckEnvelope,
  SocketHeartbeatAckData,
} from '@quickcart/contracts';
import {
  generateEd25519SocketKeyPair,
  mintSocketToken,
  type RealtimeAuthStores,
  type SocketIdentitySnapshot,
  type SocketSessionSnapshot,
} from '@quickcart/domain';
import type { EventOutboxAttrs, OrderRecord } from '@quickcart/persistence';
import { createRealtimeServer, type RealtimeServerHandle } from '../../apps/realtime/src/server.js';
import { createRealtimeOutboxHandler } from '../../apps/realtime/src/jobs/outbox-handler.js';

function connectClient(
  url: string,
  options: {
    token?: string;
    queryToken?: string;
    origin?: string;
    transports?: Array<'websocket' | 'polling'>;
  },
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = createSocketClient(url, {
      path: '/socket.io',
      transports: options.transports ?? ['websocket'],
      autoConnect: false,
      reconnection: false,
      timeout: 3000,
      ...(options.token !== undefined ? { auth: { token: options.token } } : {}),
      ...(options.queryToken !== undefined ? { query: { token: options.queryToken } } : {}),
      ...(options.origin !== undefined
        ? {
            extraHeaders: {
              Origin: options.origin,
            },
          }
        : {}),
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

describe('Stage 10 Real Socket.io Transport, Origin Guard, Command Protocol & Revocation', () => {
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

  function setupFixtureStores() {
    const customerAId = new Types.ObjectId().toHexString();
    const customerBId = new Types.ObjectId().toHexString();
    const courierId = new Types.ObjectId().toHexString();
    const adminId = new Types.ObjectId().toHexString();
    const orderAId = new Types.ObjectId();
    const assignmentAId = new Types.ObjectId();

    const users = new Map<string, SocketIdentitySnapshot>([
      [
        customerAId,
        {
          userId: customerAId,
          role: 'customer',
          status: 'Active',
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
      [
        customerBId,
        {
          userId: customerBId,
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
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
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
        'sess_cust_a_00000001',
        {
          userId: customerAId,
          sessionId: 'sess_cust_a_00000001',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
      [
        'sess_cust_b_00000001',
        {
          userId: customerBId,
          sessionId: 'sess_cust_b_00000001',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
      [
        'sess_courier_00000001',
        {
          userId: courierId,
          sessionId: 'sess_courier_00000001',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
      [
        'sess_admin_000000001',
        {
          userId: adminId,
          sessionId: 'sess_admin_000000001',
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
    ]);

    const touchUserLastSeen = vi.fn().mockResolvedValue(true);
    const touchSessionLastSeen = vi.fn().mockResolvedValue(true);

    const mockOrder = {
      _id: orderAId,
      customerId: new Types.ObjectId(customerAId),
      currentAssignmentId: assignmentAId,
      deliveryPartnerId: new Types.ObjectId(courierId),
    } as unknown as OrderRecord;

    const authStores: RealtimeAuthStores = {
      findUserById: (id) => Promise.resolve(users.get(id) ?? null),
      findSessionById: (sid) => Promise.resolve(sessions.get(sid) ?? null),
      findOrderById: (id) => Promise.resolve(id === orderAId.toHexString() ? mockOrder : null),
      touchUserLastSeen,
      touchSessionLastSeen,
    };

    return {
      customerAId,
      customerBId,
      courierId,
      adminId,
      orderAId: orderAId.toHexString(),
      assignmentAId: assignmentAId.toHexString(),
      users,
      sessions,
      touchUserLastSeen,
      touchSessionLastSeen,
      authStores,
    };
  }

  it('enforces handshake origins on websocket & polling, authenticates tokens, runs commands, isolates broadcasts, and evicts revoked idle sockets', async () => {
    const keys = generateEd25519SocketKeyPair();
    const fixture = setupFixtureStores();

    const server = createRealtimeServer({
      listenPort: 0,
      enableDurableWorker: false,
      enableWebhookWorker: false,
      requireOriginHeader: true,
      authStores: fixture.authStores,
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

    // 1. Optional internal bridge API-083 remains disabled / unexposed
    const bridgeRes = await fetch(`${baseUrl}/internal/broadcast`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId: 'evt-1' }),
    });
    expect(bridgeRes.status).toBe(404);

    // Mint tokens for A, B, courier, and admin
    const tokA = mintSocketToken({
      userId: fixture.customerAId,
      sessionId: 'sess_cust_a_00000001',
      sessionVersion: 1,
      role: 'customer',
      signingKey: keys.privateKeyPem,
    }).token;
    const tokB = mintSocketToken({
      userId: fixture.customerBId,
      sessionId: 'sess_cust_b_00000001',
      sessionVersion: 1,
      role: 'customer',
      signingKey: keys.privateKeyPem,
    }).token;
    const tokCourier = mintSocketToken({
      userId: fixture.courierId,
      sessionId: 'sess_courier_00000001',
      sessionVersion: 1,
      role: 'delivery',
      signingKey: keys.privateKeyPem,
    }).token;
    const tokAdmin = mintSocketToken({
      userId: fixture.adminId,
      sessionId: 'sess_admin_000000001',
      sessionVersion: 1,
      role: 'admin',
      signingKey: keys.privateKeyPem,
    }).token;

    // 2. Reject evil origin on BOTH websocket and polling; reject missing origin & query-string token
    await expect(
      connectClient(baseUrl, {
        token: tokA,
        origin: 'https://evil.example',
        transports: ['websocket'],
      }),
    ).rejects.toThrow();

    await expect(
      connectClient(baseUrl, {
        token: tokA,
        origin: 'https://evil.example',
        transports: ['polling'],
      }),
    ).rejects.toThrow();

    await expect(
      connectClient(baseUrl, {
        token: tokA,
        transports: ['websocket'],
      }),
    ).rejects.toThrow();

    await expect(
      connectClient(baseUrl, {
        queryToken: tokA,
        origin: 'http://localhost:3000',
        transports: ['websocket'],
      }),
    ).rejects.toThrow();

    // Reject expired & suspended credentials
    const expiredTok = mintSocketToken({
      userId: fixture.customerAId,
      sessionId: 'sess_cust_a_00000001',
      sessionVersion: 1,
      role: 'customer',
      signingKey: keys.privateKeyPem,
      now: new Date(Date.now() - 300_000),
      ttlSeconds: 30,
    }).token;
    await expect(
      connectClient(baseUrl, {
        token: expiredTok,
        origin: 'http://localhost:3000',
      }),
    ).rejects.toThrow();

    // 3. Connect Customer A (polling + websocket works), Customer B, Courier, and Admin
    const sockA = await connectClient(baseUrl, {
      token: tokA,
      origin: 'http://localhost:3000',
      transports: ['polling'],
    });
    const sockB = await connectClient(baseUrl, {
      token: tokB,
      origin: 'http://localhost:3000',
      transports: ['websocket'],
    });
    const sockCourier = await connectClient(baseUrl, {
      token: tokCourier,
      origin: 'http://localhost:3000',
      transports: ['websocket'],
    });
    const sockAdmin = await connectClient(baseUrl, {
      token: tokAdmin,
      origin: 'http://localhost:3000',
      transports: ['websocket'],
    });
    sockets.push(sockA, sockB, sockCourier, sockAdmin);

    // 4. Heartbeat updates lastSeenAt, keeps isAvailable: false untouched, and returns ASD envelope
    const courierAck = await emitWithAck<SocketAckEnvelope<SocketHeartbeatAckData>>(
      sockCourier,
      'heartbeat',
      {},
    );
    expect(courierAck.success).toBe(true);
    if (courierAck.success) {
      expect(courierAck.data.eligibleToClaim).toBe(false);
    }
    expect(fixture.users.get(fixture.courierId)?.isAvailable).toBe(false);
    expect(fixture.touchUserLastSeen).toHaveBeenCalled();

    const badHeartbeat = await emitWithAck<SocketAckEnvelope<SocketHeartbeatAckData>>(
      sockA,
      'heartbeat',
      { unexpected: true },
    );
    expect(badHeartbeat.success).toBe(false);
    if (!badHeartbeat.success) {
      expect(badHeartbeat.error.code).toBe('VALIDATION_ERROR');
    }

    // 5. Stage 10 join-order-room fails closed without Stage 11 assignment verifier, rejects B & admin
    const deniedNoHook = await emitWithAck<SocketAckEnvelope<JoinOrderRoomAckData>>(
      sockA,
      'join-order-room',
      { orderId: fixture.orderAId, assignmentId: fixture.assignmentAId },
    );
    expect(deniedNoHook.success).toBe(false);
    if (!deniedNoHook.success) {
      expect(deniedNoHook.error.code).toBe('ROOM_ACCESS_DENIED');
    }

    const deniedAdmin = await emitWithAck<SocketAckEnvelope<JoinOrderRoomAckData>>(
      sockAdmin,
      'join-order-room',
      { orderId: fixture.orderAId, assignmentId: fixture.assignmentAId },
    );
    expect(deniedAdmin.success).toBe(false);
    if (!deniedAdmin.success) {
      expect(deniedAdmin.error.code).toBe('ROOM_ACCESS_DENIED');
    }

    // 6. Future Stage 13 client commands return explicit FORBIDDEN ack
    const futureAck = await emitWithAck<SocketAckEnvelope<never>>(sockCourier, 'chat-send', {
      assignmentId: fixture.assignmentAId,
      body: 'Pending Stage 13 chat message',
    });
    expect(futureAck.success).toBe(false);
    if (!futureAck.success) {
      expect(futureAck.error.code).toBe('FORBIDDEN');
    }

    // 7. Outbox bridge publishes order-status-updated strictly to Customer A + Admin, NEVER Customer B
    const receivedByA: OrderStatusUpdatedEventPayload[] = [];
    const receivedByB: OrderStatusUpdatedEventPayload[] = [];
    const receivedByAdmin: OrderStatusUpdatedEventPayload[] = [];
    const receivedByCourier: OrderStatusUpdatedEventPayload[] = [];

    sockA.on('order-status-updated', (evt: OrderStatusUpdatedEventPayload) =>
      receivedByA.push(evt),
    );
    sockB.on('order-status-updated', (evt: OrderStatusUpdatedEventPayload) =>
      receivedByB.push(evt),
    );
    sockAdmin.on('order-status-updated', (evt: OrderStatusUpdatedEventPayload) =>
      receivedByAdmin.push(evt),
    );
    sockCourier.on('order-status-updated', (evt: OrderStatusUpdatedEventPayload) =>
      receivedByCourier.push(evt),
    );

    const outboxHandler = createRealtimeOutboxHandler({
      io: server.io,
      logger: server.logger,
    });

    const outboxEvent: EventOutboxAttrs & { _id: Types.ObjectId } = {
      _id: new Types.ObjectId(),
      eventId: 'evt-live-prep-001',
      eventType: 'orders.preparing',
      aggregateType: 'Order',
      aggregateId: new Types.ObjectId(fixture.orderAId),
      aggregateVersion: 2,
      audience: {
        kind: 'user',
        userIds: [new Types.ObjectId(fixture.customerAId)],
      },
      payload: {
        orderId: fixture.orderAId,
        orderStatus: 'Preparing',
        version: 2,
      },
      status: 'Processing',
      attemptCount: 1,
      maxAttempts: 5,
      nextAttemptAt: new Date(),
      leaseUntil: new Date(Date.now() + 30_000),
      leaseToken: 'lease-live-1',
      processedAt: null,
      purgeAt: null,
      createdAt: new Date('2026-12-10T10:15:00.000Z'),
    };

    await outboxHandler(outboxEvent, {
      leaseToken: 'lease-live-1',
      attemptCount: 1,
      maxAttempts: 5,
      renewLease: () => Promise.resolve(true),
    });

    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(receivedByA).toHaveLength(1);
    expect(receivedByA[0]).toMatchObject({
      eventId: 'evt-live-prep-001',
      orderId: fixture.orderAId,
      status: 'Preparing',
      version: 2,
    });
    expect(receivedByAdmin).toHaveLength(1);
    expect(receivedByB).toHaveLength(0);
    expect(receivedByCourier).toHaveLength(0);

    // 8. Idle socket revocation: revoke Customer A's DB session while idle -> access-revoked + evicted
    const revokedEvents: AccessRevokedEventPayload[] = [];
    sockA.on('access-revoked', (payload: AccessRevokedEventPayload) => revokedEvents.push(payload));

    const curSess = fixture.sessions.get('sess_cust_a_00000001')!;
    fixture.sessions.set('sess_cust_a_00000001', {
      ...curSess,
      revokedAt: new Date(),
    });

    const evictedCount = await server.socketRuntime.revalidateConnectedSockets();
    expect(evictedCount).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(revokedEvents).toHaveLength(1);
    expect(revokedEvents[0]).toMatchObject({
      reason: 'session_revoked',
      scope: 'session',
    });
    expect(sockA.connected).toBe(false);

    // Subsequent emission after revocation is NOT delivered to revoked Customer A
    await outboxHandler(
      {
        ...outboxEvent,
        eventId: 'evt-live-ready-002',
        eventType: 'orders.ready_for_pickup',
        aggregateVersion: 3,
        payload: {
          orderId: fixture.orderAId,
          orderStatus: 'ReadyForPickup',
          version: 3,
        },
      },
      {
        leaseToken: 'lease-live-2',
        attemptCount: 1,
        maxAttempts: 5,
        renewLease: () => Promise.resolve(true),
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(receivedByA).toHaveLength(1);
    expect(receivedByAdmin).toHaveLength(2);
    expect(receivedByB).toHaveLength(0);
  });

  it('allows isolated Stage 11 fixture verification hook on join-order-room for owning customer and assigned courier only', async () => {
    const keys = generateEd25519SocketKeyPair();
    const fixture = setupFixtureStores();

    const server = createRealtimeServer({
      listenPort: 0,
      enableDurableWorker: false,
      enableWebhookWorker: false,
      authStores: {
        ...fixture.authStores,
        verifyAssignmentAccess: ({ order, assignmentId, actorUserId, actorRole }) => {
          if (order.currentAssignmentId?.toHexString() !== assignmentId) {
            return Promise.resolve(false);
          }
          if (actorRole === 'customer') {
            return Promise.resolve(order.customerId.toHexString() === actorUserId);
          }
          if (actorRole === 'delivery') {
            return Promise.resolve(order.deliveryPartnerId?.toHexString() === actorUserId);
          }
          return Promise.resolve(false);
        },
      },
      rawEnv: {
        ENVIRONMENT: 'test',
        NODE_ENV: 'test',
        PORT: '4000',
        SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000',
        SOCKET_TOKEN_VERIFY_KEY: keys.publicKeyPem,
      },
    });
    handles.push(server);
    const { port } = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const tokA = mintSocketToken({
      userId: fixture.customerAId,
      sessionId: 'sess_cust_a_00000001',
      sessionVersion: 1,
      role: 'customer',
      signingKey: keys.privateKeyPem,
    }).token;
    const tokB = mintSocketToken({
      userId: fixture.customerBId,
      sessionId: 'sess_cust_b_00000001',
      sessionVersion: 1,
      role: 'customer',
      signingKey: keys.privateKeyPem,
    }).token;
    const tokCourier = mintSocketToken({
      userId: fixture.courierId,
      sessionId: 'sess_courier_00000001',
      sessionVersion: 1,
      role: 'delivery',
      signingKey: keys.privateKeyPem,
    }).token;

    const sockA = await connectClient(baseUrl, { token: tokA, origin: 'http://localhost:3000' });
    const sockB = await connectClient(baseUrl, { token: tokB, origin: 'http://localhost:3000' });
    const sockCourier = await connectClient(baseUrl, {
      token: tokCourier,
      origin: 'http://localhost:3000',
    });
    sockets.push(sockA, sockB, sockCourier);

    const joinCustomerAck = await emitWithAck<SocketAckEnvelope<JoinOrderRoomAckData>>(
      sockA,
      'join-order-room',
      { orderId: fixture.orderAId, assignmentId: fixture.assignmentAId },
    );
    expect(joinCustomerAck).toMatchObject({
      success: true,
      data: {
        room: `assignment:${fixture.assignmentAId}`,
        orderId: fixture.orderAId,
        assignmentId: fixture.assignmentAId,
      },
    });

    const joinCourierAck = await emitWithAck<SocketAckEnvelope<JoinOrderRoomAckData>>(
      sockCourier,
      'join-order-room',
      { orderId: fixture.orderAId, assignmentId: fixture.assignmentAId },
    );
    expect(joinCourierAck.success).toBe(true);

    const deniedOtherCustomer = await emitWithAck<SocketAckEnvelope<JoinOrderRoomAckData>>(
      sockB,
      'join-order-room',
      { orderId: fixture.orderAId, assignmentId: fixture.assignmentAId },
    );
    expect(deniedOtherCustomer.success).toBe(false);
    if (!deniedOtherCustomer.success) {
      expect(deniedOtherCustomer.error.code).toBe('ROOM_ACCESS_DENIED');
    }
  });
});
