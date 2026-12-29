import { Types } from 'mongoose';
import { io as createSocketClient, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SOCKET_EVENT_CONTRACT_REGISTRY,
  STAGE_15_ACTIVE_SERVER_EVENTS,
  SocketNotificationCreatedPayloadSchema,
  type SocketNotificationCreatedPayload,
} from '@quickcart/contracts';
import {
  createInMemorySlidingWindowRateLimiter,
  generateEd25519SocketKeyPair,
  mapOutboxEventToSocketDispatch,
  mintSocketToken,
  type LeasedWorkExecutionContext,
  type RealtimeAuthStores,
  type SocketIdentitySnapshot,
  type SocketSessionSnapshot,
} from '@quickcart/domain';
import type { EventOutboxAttrs } from '@quickcart/persistence';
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

describe('Stage 15 Socket.io notification-created room isolation & outbox dispatch', () => {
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

  it('registers notification-created and maps outbox events strictly to user:{userId}', () => {
    expect(STAGE_15_ACTIVE_SERVER_EVENTS).toContain('notification-created');
    expect(SOCKET_EVENT_CONTRACT_REGISTRY['notification-created'].eventName).toBe(
      'notification-created',
    );

    const userId = makeObjectId(7101);
    const notifId = makeObjectId(7102);
    const orderId = makeObjectId(7103);
    const now = new Date('2026-12-13T10:00:00.000Z');

    const outboxEvent: EventOutboxAttrs = {
      eventId: `notif:${notifId.toHexString()}:v1`,
      eventType: 'notifications.created',
      aggregateType: 'Notification',
      aggregateId: notifId,
      aggregateVersion: 1,
      audience: { kind: 'user', userIds: [userId] },
      payload: {
        notificationId: notifId.toHexString(),
        eventId: 'order:123:status:Preparing',
        type: 'orders.preparing',
        resourceType: 'Order',
        resourceId: orderId.toHexString(),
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

    const mapped = mapOutboxEventToSocketDispatch(outboxEvent, now);
    expect(mapped.kind).toBe('dispatch');
    if (mapped.kind === 'dispatch' && mapped.dispatch.eventName === 'notification-created') {
      expect(mapped.dispatch.rooms).toEqual([`user:${userId.toHexString()}`]);
      expect(
        SocketNotificationCreatedPayloadSchema.safeParse(mapped.dispatch.payload).success,
      ).toBe(true);
    }
  });

  it('SOCK-06 delivers notification-created only to targeted recipient user room with zero cross-user leakage', async () => {
    const keys = generateEd25519SocketKeyPair();
    const customerId = makeObjectId(7201);
    const otherCustomerId = makeObjectId(7202);
    const courierId = makeObjectId(7203);
    const adminId = makeObjectId(7204);
    const orderId = makeObjectId(7301);
    const custNotifId = makeObjectId(7401);
    const adminNotifId = makeObjectId(7402);

    const nowCursor = new Date('2026-12-13T11:00:00.000Z');

    const usersMap = new Map<string, SocketIdentitySnapshot>([
      [
        customerId.toHexString(),
        {
          userId: customerId.toHexString(),
          role: 'customer',
          status: 'Active',
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
      [
        otherCustomerId.toHexString(),
        {
          userId: otherCustomerId.toHexString(),
          role: 'customer',
          status: 'Active',
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
      [
        courierId.toHexString(),
        {
          userId: courierId.toHexString(),
          role: 'delivery',
          status: 'Active',
          isAvailable: true,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
      [
        adminId.toHexString(),
        {
          userId: adminId.toHexString(),
          role: 'admin',
          status: 'Active',
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
    ]);

    const sessionsMap = new Map<string, SocketSessionSnapshot>([
      [
        'sess_cust_s15_001',
        {
          sessionId: 'sess_cust_s15_001',
          userId: customerId.toHexString(),
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 600_000),
        },
      ],
      [
        'sess_other_s15_001',
        {
          sessionId: 'sess_other_s15_001',
          userId: otherCustomerId.toHexString(),
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 600_000),
        },
      ],
      [
        'sess_cour_s15_001',
        {
          sessionId: 'sess_cour_s15_001',
          userId: courierId.toHexString(),
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 600_000),
        },
      ],
      [
        'sess_admin_s15_001',
        {
          sessionId: 'sess_admin_s15_001',
          userId: adminId.toHexString(),
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 600_000),
        },
      ],
    ]);

    const authStores: RealtimeAuthStores = {
      findUserById: (uid) => Promise.resolve(usersMap.get(uid) ?? null),
      findSessionById: (sid) => Promise.resolve(sessionsMap.get(sid) ?? null),
      findOrderById: () => Promise.resolve(null),
      findAssignmentById: () => Promise.resolve(null),
      getStoreSettings: () => Promise.resolve(null),
      touchUserLastSeen: () => Promise.resolve(true),
      touchSessionLastSeen: () => Promise.resolve(true),
      verifyAssignmentAccess: () => Promise.resolve(false),
    };

    const server = createRealtimeServer({
      listenPort: 0,
      enableDurableWorker: false,
      enableWebhookWorker: false,
      nowFn: () => nowCursor,
      authStores,
      socketRateLimiter: createInMemorySlidingWindowRateLimiter(),
      rawEnv: {
        NODE_ENV: 'test',
        ENVIRONMENT: 'test',
        PORT: '4000',
        LOG_LEVEL: 'error',
        APP_ORIGIN: 'http://localhost:3000',
        SOCKET_ALLOWED_ORIGINS: 'http://localhost:3000',
        SOCKET_TOKEN_VERIFY_KEY: keys.publicKeyPem,
        SOCKET_SESSION_CHECK_INTERVAL_MS: '60000',
      },
    });
    handles.push(server);
    const { port } = await server.start();
    const url = `http://127.0.0.1:${port}`;

    const mint = (uid: string, sid: string, role: 'customer' | 'delivery' | 'admin') =>
      mintSocketToken({
        userId: uid,
        sessionId: sid,
        sessionVersion: 1,
        role,
        ttlSeconds: 120,
        signingKey: keys.privateKeyPem,
        now: nowCursor,
      }).token;

    const custSock = await connectClient(url, {
      token: mint(customerId.toHexString(), 'sess_cust_s15_001', 'customer'),
    });
    const otherSock = await connectClient(url, {
      token: mint(otherCustomerId.toHexString(), 'sess_other_s15_001', 'customer'),
    });
    const courierSock = await connectClient(url, {
      token: mint(courierId.toHexString(), 'sess_cour_s15_001', 'delivery'),
    });
    const adminSock = await connectClient(url, {
      token: mint(adminId.toHexString(), 'sess_admin_s15_001', 'admin'),
    });
    sockets.push(custSock, otherSock, courierSock, adminSock);

    const custNotices: SocketNotificationCreatedPayload[] = [];
    const otherNotices: SocketNotificationCreatedPayload[] = [];
    const courierNotices: SocketNotificationCreatedPayload[] = [];
    const adminNotices: SocketNotificationCreatedPayload[] = [];

    custSock.on('notification-created', (p: SocketNotificationCreatedPayload) =>
      custNotices.push(p),
    );
    otherSock.on('notification-created', (p: SocketNotificationCreatedPayload) =>
      otherNotices.push(p),
    );
    courierSock.on('notification-created', (p: SocketNotificationCreatedPayload) =>
      courierNotices.push(p),
    );
    adminSock.on('notification-created', (p: SocketNotificationCreatedPayload) =>
      adminNotices.push(p),
    );

    const outboxHandler = createRealtimeOutboxHandler({
      io: server.io,
      logger: server.logger,
      nowFn: () => nowCursor,
      authStores,
    });

    const dummyCtx: LeasedWorkExecutionContext = {
      leaseToken: 'test-lease-s15',
      attemptCount: 1,
      maxAttempts: 5,
      renewLease: () => Promise.resolve(true),
    };

    await outboxHandler(
      {
        _id: makeObjectId(8101),
        eventId: `notif:${custNotifId.toHexString()}:v1`,
        eventType: 'notifications.created',
        aggregateType: 'Notification',
        aggregateId: custNotifId,
        aggregateVersion: 1,
        audience: { kind: 'user', userIds: [customerId] },
        payload: {
          notificationId: custNotifId.toHexString(),
          eventId: 'order:123:status:Preparing',
          type: 'orders.preparing',
          resourceType: 'Order',
          resourceId: orderId.toHexString(),
        },
        occurredAt: nowCursor,
      } as unknown as Parameters<typeof outboxHandler>[0],
      dummyCtx,
    );

    await outboxHandler(
      {
        _id: makeObjectId(8102),
        eventId: `notif:${adminNotifId.toHexString()}:v1`,
        eventType: 'notifications.created',
        aggregateType: 'Notification',
        aggregateId: adminNotifId,
        aggregateVersion: 1,
        audience: { kind: 'user', userIds: [adminId] },
        payload: {
          notificationId: adminNotifId.toHexString(),
          eventId: `failure:${orderId.toHexString()}:admin:${adminId.toHexString()}`,
          type: 'dispatch.delivery_failed',
          resourceType: 'DeliveryAssignment',
          resourceId: makeObjectId(8900).toHexString(),
        },
        occurredAt: nowCursor,
      } as unknown as Parameters<typeof outboxHandler>[0],
      dummyCtx,
    );

    await new Promise((r) => setTimeout(r, 80));

    expect(custNotices).toHaveLength(1);
    expect(custNotices[0]?.notificationId).toBe(custNotifId.toHexString());
    expect(custNotices[0]?.type).toBe('orders.preparing');

    expect(adminNotices).toHaveLength(1);
    expect(adminNotices[0]?.notificationId).toBe(adminNotifId.toHexString());
    expect(adminNotices[0]?.type).toBe('dispatch.delivery_failed');

    expect(otherNotices).toHaveLength(0);
    expect(courierNotices).toHaveLength(0);
  });
});
