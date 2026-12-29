import { Types } from 'mongoose';
import { io as createSocketClient, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AccessRevokedEventPayload,
  ChatMessageDto,
  JoinOrderRoomAckData,
  SocketAckEnvelope,
  SocketChatReadUpdatedPayload,
} from '@quickcart/contracts';
import {
  compareChatCursors,
  createInMemorySlidingWindowRateLimiter,
  generateEd25519SocketKeyPair,
  markChatReadService,
  mintSocketToken,
  sendChatMessageService,
  type ChatServiceStores,
  type ChatUserSummarySnapshot,
  type LeasedWorkExecutionContext,
  type RealtimeAuthStores,
  type SocketIdentitySnapshot,
  type SocketSessionSnapshot,
} from '@quickcart/domain';
import type {
  ChatMessageRecord,
  ChatReadStateRecord,
  DeliveryAssignmentRecord,
  EventOutboxAttrs,
  OrderRecord,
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

describe('Stage 13 Socket.io Assignment Chat Delivery, Outbox Privacy & Revocation Eviction', () => {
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

  it('delivers private assignment chat via Socket & outbox strictly to customer and active courier, blocks admin/unrelated users, and evicts immediately upon revocation', async () => {
    const keys = generateEd25519SocketKeyPair();
    const customerId = makeObjectId(11);
    const unrelatedCustomerId = makeObjectId(12);
    const courierId = makeObjectId(21);
    const adminId = makeObjectId(31);
    const orderId = makeObjectId(101);
    const assignmentId = makeObjectId(201);

    const nowCursor = new Date('2026-12-11T10:00:00.000Z');

    let orderRecord = {
      _id: orderId,
      orderNumber: 'QC-2026-S13',
      customerId,
      customerName: 'Asha Customer',
      orderStatus: 'OutForDelivery',
      currentAssignmentId: assignmentId,
      deliveryPartnerId: courierId,
      version: 6,
    } as unknown as OrderRecord;

    let assignmentRecord = {
      _id: assignmentId,
      orderId,
      attemptNumber: 1,
      status: 'Assigned',
      custodyStatus: 'Held',
      isActive: true,
      assignedTo: courierId,
      cancelledAt: null,
      version: 3,
    } as unknown as DeliveryAssignmentRecord;

    const usersMap = new Map<string, SocketIdentitySnapshot & { name: string }>([
      [
        customerId.toHexString(),
        {
          userId: customerId.toHexString(),
          name: 'Asha Customer',
          role: 'customer',
          status: 'Active',
          isAvailable: false,
          activeOrderId: null,
          activeAssignmentId: null,
          sessionVersion: 1,
        },
      ],
      [
        unrelatedCustomerId.toHexString(),
        {
          userId: unrelatedCustomerId.toHexString(),
          name: 'Other Customer',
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
          name: 'Ravi Courier',
          role: 'delivery',
          status: 'Active',
          isAvailable: false,
          activeOrderId: orderId.toHexString(),
          activeAssignmentId: assignmentId.toHexString(),
          sessionVersion: 1,
        },
      ],
      [
        adminId.toHexString(),
        {
          userId: adminId.toHexString(),
          name: 'Admin User',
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
        'sess_cust_s13_000001',
        {
          sessionId: 'sess_cust_s13_000001',
          userId: customerId.toHexString(),
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 600_000),
        },
      ],
      [
        'sess_other_s13_00001',
        {
          sessionId: 'sess_other_s13_00001',
          userId: unrelatedCustomerId.toHexString(),
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 600_000),
        },
      ],
      [
        'sess_courier_s13_001',
        {
          sessionId: 'sess_courier_s13_001',
          userId: courierId.toHexString(),
          sessionVersion: 1,
          revokedAt: null,
          expiresAt: new Date(nowCursor.getTime() + 600_000),
        },
      ],
      [
        'sess_admin_s13_00001',
        {
          sessionId: 'sess_admin_s13_00001',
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
      findOrderById: (oid) => Promise.resolve(oid === orderId.toHexString() ? orderRecord : null),
      findAssignmentById: (aid) =>
        Promise.resolve(aid === assignmentId.toHexString() ? assignmentRecord : null),
      getStoreSettings: () => Promise.resolve(null),
      touchUserLastSeen: () => Promise.resolve(true),
      touchSessionLastSeen: () => Promise.resolve(true),
      verifyAssignmentAccess: ({ order, assignmentId: aid, actorUserId, actorRole }) => {
        if (
          !assignmentRecord.isActive ||
          assignmentRecord.status !== 'Assigned' ||
          assignmentRecord._id.toHexString() !== aid ||
          order.currentAssignmentId?.toHexString() !== aid
        ) {
          return Promise.resolve(false);
        }
        if (actorRole === 'customer') {
          return Promise.resolve(order.customerId.toHexString() === actorUserId);
        }
        if (actorRole === 'delivery') {
          return Promise.resolve(
            assignmentRecord.assignedTo?.toHexString() === actorUserId &&
              order.deliveryPartnerId?.toHexString() === actorUserId,
          );
        }
        return Promise.resolve(false);
      },
    };

    const messages: ChatMessageRecord[] = [];
    const readStates = new Map<string, ChatReadStateRecord>();
    const enqueuedOutbox: EventOutboxAttrs[] = [];
    let nextSeq = 700;

    const chatStores: Partial<ChatServiceStores> = {
      runInTransaction: (op) => op(undefined),
      findAssignmentById: (aid) =>
        Promise.resolve(aid === assignmentId.toHexString() ? assignmentRecord : null),
      listAssignmentsByOrderId: () => Promise.resolve([assignmentRecord]),
      findOrderById: (oid) => Promise.resolve(oid === orderId.toHexString() ? orderRecord : null),
      findUsersByIds: (ids) => {
        const res = new Map<string, ChatUserSummarySnapshot>();
        for (const id of ids) {
          const u = usersMap.get(id);
          if (u) {
            res.set(id, {
              _id: new Types.ObjectId(u.userId),
              name: u.name,
              role: u.role,
              status: u.status,
              activeOrderId: u.activeOrderId ? new Types.ObjectId(u.activeOrderId) : null,
              activeAssignmentId: u.activeAssignmentId
                ? new Types.ObjectId(u.activeAssignmentId)
                : null,
            });
          }
        }
        return Promise.resolve(res);
      },
      findMessageByClientKey: (aid, sid, cmid) =>
        Promise.resolve(
          messages.find(
            (m) =>
              m.assignmentId.equals(aid) && m.senderId.equals(sid) && m.clientMessageId === cmid,
          ) ?? null,
        ),
      findMessageByIdInAssignment: (aid, mid) =>
        Promise.resolve(
          messages.find((m) => m.assignmentId.equals(aid) && m._id.equals(mid)) ?? null,
        ),
      countRecentMessagesBySenderSince: (sid, since, aid) =>
        Promise.resolve(
          messages.filter(
            (m) => m.senderId.equals(sid) && m.assignmentId.equals(aid) && m.createdAt >= since,
          ).length,
        ),
      insertMessageIdempotent: (input) => {
        const existing = messages.find(
          (m) =>
            m.assignmentId.equals(input.assignmentId) &&
            m.senderId.equals(input.senderId) &&
            m.clientMessageId === input.clientMessageId,
        );
        if (existing) {
          return Promise.resolve({ record: existing, created: false });
        }
        nextSeq += 1;
        const createdAt = input.createdAt ?? nowCursor;
        const rec: ChatMessageRecord = {
          _id: makeObjectId(nextSeq),
          orderId: input.orderId,
          assignmentId: input.assignmentId,
          senderId: input.senderId,
          senderRole: input.senderRole,
          clientMessageId: input.clientMessageId,
          text: input.text,
          purgeAt: input.purgeAt,
          createdAt,
          updatedAt: createdAt,
        };
        messages.push(rec);
        return Promise.resolve({ record: rec, created: true });
      },
      listReadStatesForAssignment: () => Promise.resolve(Array.from(readStates.values())),
      countUnreadForUser: () => Promise.resolve(0),
      upsertMonotonicReadState: ({
        assignmentId: aid,
        userId,
        targetMessageId,
        targetMessageCreatedAt,
        purgeAt,
      }) => {
        const key = `${aid.toHexString()}:${userId.toHexString()}`;
        const prev = readStates.get(key);
        if (
          prev?.lastReadMessageAt &&
          prev.lastReadMessageId &&
          compareChatCursors(
            { createdAt: targetMessageCreatedAt, id: targetMessageId },
            { createdAt: prev.lastReadMessageAt, id: prev.lastReadMessageId },
          ) <= 0
        ) {
          return Promise.resolve({ record: prev, updated: false });
        }
        nextSeq += 1;
        const rec: ChatReadStateRecord = {
          _id: makeObjectId(nextSeq),
          assignmentId: aid,
          userId,
          lastReadMessageId: targetMessageId,
          lastReadMessageAt: targetMessageCreatedAt,
          purgeAt,
          createdAt: nowCursor,
          updatedAt: nowCursor,
        };
        readStates.set(key, rec);
        return Promise.resolve({ record: rec, updated: true });
      },
      enqueueOutboxEvent: (evt) => {
        enqueuedOutbox.push(evt as unknown as EventOutboxAttrs);
        return Promise.resolve(evt);
      },
    };

    const server = createRealtimeServer({
      listenPort: 0,
      enableDurableWorker: false,
      enableWebhookWorker: false,
      nowFn: () => nowCursor,
      authStores,
      chatStores,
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

    const mint = (userId: string, sessionId: string, role: 'customer' | 'delivery' | 'admin') =>
      mintSocketToken({
        userId,
        sessionId,
        sessionVersion: 1,
        role,
        ttlSeconds: 120,
        signingKey: keys.privateKeyPem,
        now: nowCursor,
      }).token;

    const custSock = await connectClient(url, {
      token: mint(customerId.toHexString(), 'sess_cust_s13_000001', 'customer'),
    });
    const courierSock = await connectClient(url, {
      token: mint(courierId.toHexString(), 'sess_courier_s13_001', 'delivery'),
    });
    const otherSock = await connectClient(url, {
      token: mint(unrelatedCustomerId.toHexString(), 'sess_other_s13_00001', 'customer'),
    });
    const adminSock = await connectClient(url, {
      token: mint(adminId.toHexString(), 'sess_admin_s13_00001', 'admin'),
    });
    sockets.push(custSock, courierSock, otherSock, adminSock);

    const custReceived: ChatMessageDto[] = [];
    const courierReceived: ChatMessageDto[] = [];
    const otherReceived: ChatMessageDto[] = [];
    const adminReceived: ChatMessageDto[] = [];
    const custReads: SocketChatReadUpdatedPayload[] = [];
    const courierReads: SocketChatReadUpdatedPayload[] = [];
    const adminReads: SocketChatReadUpdatedPayload[] = [];
    const courierAccessRevoked: AccessRevokedEventPayload[] = [];

    custSock.on('receive-chat-message', (m: ChatMessageDto) => custReceived.push(m));
    courierSock.on('receive-chat-message', (m: ChatMessageDto) => courierReceived.push(m));
    otherSock.on('receive-chat-message', (m: ChatMessageDto) => otherReceived.push(m));
    adminSock.on('receive-chat-message', (m: ChatMessageDto) => adminReceived.push(m));
    custSock.on('chat-read-updated', (r: SocketChatReadUpdatedPayload) => custReads.push(r));
    courierSock.on('chat-read-updated', (r: SocketChatReadUpdatedPayload) => courierReads.push(r));
    adminSock.on('chat-read-updated', (r: SocketChatReadUpdatedPayload) => adminReads.push(r));
    courierSock.on('access-revoked', (r: AccessRevokedEventPayload) =>
      courierAccessRevoked.push(r),
    );

    // Customer & active courier join assignment room -> receive canSend: true; admin is rejected
    const custJoin = await emitWithAck<SocketAckEnvelope<JoinOrderRoomAckData>>(
      custSock,
      'join-order-room',
      { orderId: orderId.toHexString(), assignmentId: assignmentId.toHexString() },
    );
    expect(custJoin.success).toBe(true);
    if (custJoin.success) {
      expect(custJoin.data.canSend).toBe(true);
    }

    const courierJoin = await emitWithAck<SocketAckEnvelope<JoinOrderRoomAckData>>(
      courierSock,
      'join-order-room',
      { orderId: orderId.toHexString(), assignmentId: assignmentId.toHexString() },
    );
    expect(courierJoin.success).toBe(true);

    const adminJoin = await emitWithAck<SocketAckEnvelope<JoinOrderRoomAckData>>(
      adminSock,
      'join-order-room',
      { orderId: orderId.toHexString(), assignmentId: assignmentId.toHexString() },
    );
    expect(adminJoin.success).toBe(false);

    // Send chat message via Socket.io -> broadcast once cleanly to customer + active courier only
    const sendAck = await emitWithAck<SocketAckEnvelope<ChatMessageDto>>(
      custSock,
      'send-chat-message',
      {
        assignmentId: assignmentId.toHexString(),
        clientMessageId: 'qc-sock-00000001',
        text: 'Drop groceries at porch please',
      },
    );
    expect(sendAck.success).toBe(true);

    // Duplicate send with same clientMessageId replays ack without emitting a duplicate broadcast
    const replayAck = await emitWithAck<SocketAckEnvelope<ChatMessageDto>>(
      custSock,
      'send-chat-message',
      {
        assignmentId: assignmentId.toHexString(),
        clientMessageId: 'qc-sock-00000001',
        text: 'Drop groceries at porch please',
      },
    );
    expect(replayAck.success).toBe(true);

    await new Promise((r) => setTimeout(r, 80));
    expect(custReceived).toHaveLength(1);
    expect(courierReceived).toHaveLength(1);
    expect(otherReceived).toHaveLength(0);
    expect(adminReceived).toHaveLength(0);

    // Admin attempting Socket send-chat-message gets FORBIDDEN
    const adminSendAck = await emitWithAck<SocketAckEnvelope<ChatMessageDto>>(
      adminSock,
      'send-chat-message',
      {
        assignmentId: assignmentId.toHexString(),
        clientMessageId: 'qc-sock-admin-01',
        text: 'Admin message',
      },
    );
    expect(adminSendAck.success).toBe(false);
    if (!adminSendAck.success) {
      expect(adminSendAck.error.code).toBe('FORBIDDEN');
    }

    // REST send & mark-read via EventOutbox dispatch privately via outboxHandler
    const outboxHandler = createRealtimeOutboxHandler({
      io: server.io,
      logger: server.logger,
      nowFn: () => nowCursor,
      authStores,
    });

    const restSendOutcome = await sendChatMessageService({
      actor: {
        userId: courierId.toHexString(),
        role: 'delivery',
        status: 'Active',
        name: 'Ravi Courier',
        activeOrderId: orderId.toHexString(),
        activeAssignmentId: assignmentId.toHexString(),
      },
      assignmentId: assignmentId.toHexString(),
      rawBody: { clientMessageId: 'qc-rest-00000001', text: 'Confirmed, heading up stairs' },
      now: nowCursor,
      stores: chatStores,
    });

    await markChatReadService({
      actor: { userId: customerId.toHexString(), role: 'customer', status: 'Active' },
      assignmentId: assignmentId.toHexString(),
      rawBody: { lastReadMessageId: restSendOutcome.message.id },
      now: nowCursor,
      stores: chatStores,
    });

    const dummyCtx: LeasedWorkExecutionContext = {
      leaseToken: 'test-lease-token-s13',
      attemptCount: 1,
      maxAttempts: 5,
      renewLease: () => Promise.resolve(true),
    };

    for (const evt of enqueuedOutbox) {
      await outboxHandler(evt as unknown as Parameters<typeof outboxHandler>[0], dummyCtx);
    }

    await new Promise((r) => setTimeout(r, 80));
    expect(custReceived).toHaveLength(2);
    expect(courierReceived).toHaveLength(2);
    expect(courierReads).toHaveLength(1);
    expect(custReads).toHaveLength(1);
    expect(adminReceived).toHaveLength(0);
    expect(adminReads).toHaveLength(0);
    expect(otherReceived).toHaveLength(0);

    // Evict courier via dispatch.assignment_revoked -> courier leaves room & cannot send subsequent chat
    assignmentRecord = {
      ...assignmentRecord,
      status: 'Cancelled',
      isActive: false,
      cancelledAt: nowCursor,
    } as unknown as DeliveryAssignmentRecord;
    orderRecord = {
      ...orderRecord,
      orderStatus: 'ReadyForPickup',
      currentAssignmentId: null,
      deliveryPartnerId: null,
    } as unknown as OrderRecord;
    const prevCourier = usersMap.get(courierId.toHexString())!;
    usersMap.set(courierId.toHexString(), {
      ...prevCourier,
      activeOrderId: null,
      activeAssignmentId: null,
    });

    await outboxHandler(
      {
        _id: makeObjectId(991),
        eventId: 'revoke-chat-evt-1',
        eventType: 'dispatch.assignment_revoked',
        aggregateType: 'Order',
        aggregateId: orderId,
        aggregateVersion: 7,
        audience: {
          kind: 'assignment',
          assignmentId,
          userIds: [courierId],
        },
        payload: {
          assignmentId: assignmentId.toHexString(),
          orderId: orderId.toHexString(),
          formerCourierId: courierId.toHexString(),
          reason: 'Reassigned to another courier',
          revokedAt: nowCursor.toISOString(),
        },
        occurredAt: nowCursor,
      } as unknown as Parameters<typeof outboxHandler>[0],
      dummyCtx,
    );

    await new Promise((r) => setTimeout(r, 80));
    expect(courierAccessRevoked.some((e) => e.reason === 'assignment_revoked')).toBe(true);

    // Revoked courier's late send-chat-message is rejected cleanly with FORBIDDEN
    const lateCourierSend = await emitWithAck<SocketAckEnvelope<ChatMessageDto>>(
      courierSock,
      'send-chat-message',
      {
        assignmentId: assignmentId.toHexString(),
        clientMessageId: 'qc-sock-late-0001',
        text: 'Can I still message?',
      },
    );
    expect(lateCourierSend.success).toBe(false);
    if (!lateCourierSend.success) {
      expect(lateCourierSend.error.code).toBe('FORBIDDEN');
    }
  });
});
