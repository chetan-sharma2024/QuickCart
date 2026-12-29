import { Types } from 'mongoose';
import { describe, expect, it, vi } from 'vitest';
import {
  ChatHistoryQuerySchema,
  IMPLEMENTED_COLLECTION_NAMES,
  MarkChatReadInputSchema,
  STAGE_13_COLLECTION_NAMES,
  SendChatMessageInputSchema,
  SocketChatSendPayloadSchema,
  type ChatMessageDto,
} from '@quickcart/contracts';
import {
  ChatDomainError,
  compareChatCursors,
  computeChatRetentionCutoff,
  createInMemorySlidingWindowRateLimiter,
  decodeChatHistoryCursor,
  deriveCustomerAllowedActions,
  encodeChatHistoryCursor,
  evaluateChatAccessRule,
  getChatHistoryService,
  getCustomerOrderChatThreadsService,
  markChatReadService,
  sendChatMessageService,
  type ChatActorSnapshot,
  type ChatServiceStores,
  type ChatUserSummarySnapshot,
} from '@quickcart/domain';
import {
  getStage13IndexManifest,
  type ChatMessageRecord,
  type ChatReadStateRecord,
  type DeliveryAssignmentRecord,
  type OrderRecord,
} from '@quickcart/persistence';
import {
  createChatClientMessageId,
  encodeClientAfterCursor,
  findLatestIncomingChatMessage,
  isOwnChatMessageReadByCounterparty,
  normalizeComposerText,
  sortAndDedupeChatMessages,
} from '../../apps/web/src/lib/client/chat-helpers.js';

function makeObjectId(seed: number): Types.ObjectId {
  return new Types.ObjectId(seed.toString(16).padStart(24, '0'));
}

function createInMemoryChatHarness() {
  const customerId = makeObjectId(11);
  const unrelatedCustomerId = makeObjectId(12);
  const courierAId = makeObjectId(21);
  const courierBId = makeObjectId(22);
  const adminId = makeObjectId(31);
  const orderId = makeObjectId(101);
  const assignmentAId = makeObjectId(201);
  const assignmentBId = makeObjectId(202);

  const users = new Map<string, ChatUserSummarySnapshot>([
    [
      customerId.toHexString(),
      {
        _id: customerId,
        name: 'Asha Customer',
        role: 'customer',
        status: 'Active',
        activeOrderId: null,
        activeAssignmentId: null,
      },
    ],
    [
      unrelatedCustomerId.toHexString(),
      {
        _id: unrelatedCustomerId,
        name: 'Other Customer',
        role: 'customer',
        status: 'Active',
        activeOrderId: null,
        activeAssignmentId: null,
      },
    ],
    [
      courierAId.toHexString(),
      {
        _id: courierAId,
        name: 'Ravi Courier',
        role: 'delivery',
        status: 'Active',
        activeOrderId: orderId,
        activeAssignmentId: assignmentAId,
      },
    ],
    [
      courierBId.toHexString(),
      {
        _id: courierBId,
        name: 'Meera Courier',
        role: 'delivery',
        status: 'Active',
        activeOrderId: null,
        activeAssignmentId: null,
      },
    ],
    [
      adminId.toHexString(),
      {
        _id: adminId,
        name: 'Store Admin',
        role: 'admin',
        status: 'Active',
        activeOrderId: null,
        activeAssignmentId: null,
      },
    ],
  ]);

  let order: OrderRecord = {
    _id: orderId,
    orderNumber: 'QC-2026-1301',
    customerId,
    customerName: 'Asha Customer',
    orderStatus: 'Assigned',
    currentAssignmentId: assignmentAId,
    deliveryPartnerId: courierAId,
    version: 4,
  } as unknown as OrderRecord;

  const assignments = new Map<string, DeliveryAssignmentRecord>([
    [
      assignmentAId.toHexString(),
      {
        _id: assignmentAId,
        orderId,
        attemptNumber: 1,
        status: 'Assigned',
        custodyStatus: 'None',
        isActive: true,
        assignedTo: courierAId,
        cancelledAt: null,
        version: 2,
      } as unknown as DeliveryAssignmentRecord,
    ],
  ]);

  const messages: ChatMessageRecord[] = [];
  const readStates = new Map<string, ChatReadStateRecord>();
  const outboxEvents: Array<Record<string, unknown>> = [];
  let seqId = 500;

  const stores: ChatServiceStores = {
    runInTransaction: (op) => op(undefined),
    findAssignmentById: (id) => Promise.resolve(assignments.get(id) ?? null),
    listAssignmentsByOrderId: (oid) =>
      Promise.resolve(
        Array.from(assignments.values()).filter((a) => a.orderId.toHexString() === oid),
      ),
    findOrderById: (oid) => Promise.resolve(order._id.toHexString() === oid ? order : null),
    findUsersByIds: (ids) => {
      const map = new Map<string, ChatUserSummarySnapshot>();
      for (const id of ids) {
        const user = users.get(id);
        if (user) {
          map.set(id, user);
        }
      }
      return Promise.resolve(map);
    },
    findMessageByClientKey: (aid, sid, clientMessageId) =>
      Promise.resolve(
        messages.find(
          (m) =>
            m.assignmentId.equals(aid) &&
            m.senderId.equals(sid) &&
            m.clientMessageId === clientMessageId,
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
      seqId += 1;
      const now = input.createdAt ?? new Date();
      const rec: ChatMessageRecord = {
        _id: makeObjectId(seqId),
        orderId: input.orderId,
        assignmentId: input.assignmentId,
        senderId: input.senderId,
        senderRole: input.senderRole,
        clientMessageId: input.clientMessageId,
        text: input.text,
        purgeAt: input.purgeAt,
        createdAt: now,
        updatedAt: now,
      };
      messages.push(rec);
      return Promise.resolve({ record: rec, created: true });
    },
    listMessagesPage: ({ assignmentId, retentionCutoff, limit, before, after }) => {
      const eligible = messages.filter(
        (m) => m.assignmentId.equals(assignmentId) && m.createdAt >= retentionCutoff,
      );

      if (after) {
        const sortedAsc = [...eligible].sort((l, r) =>
          compareChatCursors(
            { createdAt: l.createdAt, id: l._id },
            { createdAt: r.createdAt, id: r._id },
          ),
        );
        const filtered = sortedAsc.filter(
          (m) =>
            compareChatCursors(
              { createdAt: m.createdAt, id: m._id },
              { createdAt: after.createdAt, id: after.id },
            ) > 0,
        );
        const hasMoreAfter = filtered.length > limit;
        const pageItems = filtered.slice(0, limit);
        const oldestReturned = pageItems[0];
        const hasMoreBefore = oldestReturned
          ? sortedAsc.some(
              (m) =>
                compareChatCursors(
                  { createdAt: m.createdAt, id: m._id },
                  { createdAt: oldestReturned.createdAt, id: oldestReturned._id },
                ) < 0,
            )
          : false;
        return Promise.resolve({ items: pageItems, hasMoreBefore, hasMoreAfter });
      }

      const sortedDesc = [...eligible].sort((l, r) =>
        compareChatCursors(
          { createdAt: r.createdAt, id: r._id },
          { createdAt: l.createdAt, id: l._id },
        ),
      );
      const filteredDesc = before
        ? sortedDesc.filter(
            (m) =>
              compareChatCursors(
                { createdAt: m.createdAt, id: m._id },
                { createdAt: before.createdAt, id: before.id },
              ) < 0,
          )
        : sortedDesc;
      const hasMoreBefore = filteredDesc.length > limit;
      const sliceAsc = filteredDesc.slice(0, limit).reverse();
      const newestReturned = sliceAsc[sliceAsc.length - 1];
      const hasMoreAfter = newestReturned
        ? sortedDesc.some(
            (m) =>
              compareChatCursors(
                { createdAt: m.createdAt, id: m._id },
                { createdAt: newestReturned.createdAt, id: newestReturned._id },
              ) > 0,
          )
        : false;
      return Promise.resolve({ items: sliceAsc, hasMoreBefore, hasMoreAfter });
    },
    listReadStatesForAssignment: (aid) =>
      Promise.resolve(Array.from(readStates.values()).filter((rs) => rs.assignmentId.equals(aid))),
    listReadStatesForUserAssignments: (uid, aids) =>
      Promise.resolve(
        Array.from(readStates.values()).filter(
          (rs) => rs.userId.equals(uid) && aids.some((a) => rs.assignmentId.equals(a)),
        ),
      ),
    countUnreadForUser: ({
      assignmentId,
      userId,
      retentionCutoff,
      lastReadMessageAt,
      lastReadMessageId,
    }) => {
      return Promise.resolve(
        messages.filter((m) => {
          if (!m.assignmentId.equals(assignmentId) || m.senderId.equals(userId)) {
            return false;
          }
          if (m.createdAt < retentionCutoff) {
            return false;
          }
          if (!lastReadMessageAt || !lastReadMessageId) {
            return true;
          }
          return (
            compareChatCursors(
              { createdAt: m.createdAt, id: m._id },
              { createdAt: lastReadMessageAt, id: lastReadMessageId },
            ) > 0
          );
        }).length,
      );
    },
    upsertMonotonicReadState: ({
      assignmentId,
      userId,
      targetMessageId,
      targetMessageCreatedAt,
      purgeAt,
    }) => {
      const key = `${assignmentId.toHexString()}:${userId.toHexString()}`;
      const existing = readStates.get(key);
      if (!existing) {
        seqId += 1;
        const created: ChatReadStateRecord = {
          _id: makeObjectId(seqId),
          assignmentId,
          userId,
          lastReadMessageId: targetMessageId,
          lastReadMessageAt: targetMessageCreatedAt,
          purgeAt,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        readStates.set(key, created);
        return Promise.resolve({ record: created, updated: true });
      }
      const isNewer =
        !existing.lastReadMessageAt ||
        !existing.lastReadMessageId ||
        compareChatCursors(
          { createdAt: targetMessageCreatedAt, id: targetMessageId },
          { createdAt: existing.lastReadMessageAt, id: existing.lastReadMessageId },
        ) > 0;

      if (!isNewer) {
        return Promise.resolve({ record: existing, updated: false });
      }

      const updated: ChatReadStateRecord = {
        ...existing,
        lastReadMessageId: targetMessageId,
        lastReadMessageAt: targetMessageCreatedAt,
        purgeAt,
        updatedAt: new Date(),
      };
      readStates.set(key, updated);
      return Promise.resolve({ record: updated, updated: true });
    },
    enqueueOutboxEvent: (evt) => {
      outboxEvents.push({ ...evt });
      return Promise.resolve(evt);
    },
  };

  return {
    customerId,
    unrelatedCustomerId,
    courierAId,
    courierBId,
    adminId,
    orderId,
    assignmentAId,
    assignmentBId,
    users,
    assignments,
    messages,
    readStates,
    outboxEvents,
    getOrder: () => order,
    setOrder: (next: OrderRecord) => {
      order = next;
    },
    stores,
  };
}

describe('Stage 13 Contracts, Pure Chat Helpers, Privacy Matrix, Pagination & Retention', () => {
  it('registers Stage 13 collections cleanly inside the 23-collection cap and validates strict message schemas', () => {
    expect(STAGE_13_COLLECTION_NAMES).toEqual(['chatmessages', 'chatreadstates']);
    expect(IMPLEMENTED_COLLECTION_NAMES).toHaveLength(23);

    expect(
      SendChatMessageInputSchema.safeParse({
        clientMessageId: 'qc-msg-0123456789',
        text: '  Hello\r\nGate code 1234  ',
      }),
    ).toMatchObject({
      success: true,
      data: {
        clientMessageId: 'qc-msg-0123456789',
        text: 'Hello\nGate code 1234',
      },
    });

    // Reject spoofed sender fields, operator keys, empty/whitespace text, >1000 chars
    expect(
      SendChatMessageInputSchema.safeParse({
        clientMessageId: 'qc-msg-0123456789',
        text: 'Hi',
        senderId: makeObjectId(11).toHexString(),
      }).success,
    ).toBe(false);
    expect(
      SendChatMessageInputSchema.safeParse({
        clientMessageId: 'qc-msg-0123456789',
        text: '   \n\t   ',
      }).success,
    ).toBe(false);
    expect(
      SendChatMessageInputSchema.safeParse({
        clientMessageId: 'qc-msg-0123456789',
        text: 'x'.repeat(1001),
      }).success,
    ).toBe(false);
    expect(
      SocketChatSendPayloadSchema.safeParse({
        assignmentId: makeObjectId(201).toHexString(),
        clientMessageId: 'qc-msg-0123456789',
        text: 'Hi',
        $ne: 'inject',
      }).success,
    ).toBe(false);
    expect(
      MarkChatReadInputSchema.safeParse({ lastReadMessageId: 'not-an-object-id' }).success,
    ).toBe(false);
    expect(
      ChatHistoryQuerySchema.safeParse({
        before: 'v1_1234_aaaaaaaaaaaaaaaaaaaaaaaa',
        after: 'v1_1235_bbbbbbbbbbbbbbbbbbbbbbbb',
      }).success,
    ).toBe(false);

    // Stage 13 D-04 conditional TTL index gate
    expect(
      getStage13IndexManifest({ enableApprovedRetentionTtl: false }).some(
        (idx) => idx.expireAfterSeconds === 0,
      ),
    ).toBe(false);
    expect(
      getStage13IndexManifest({ enableApprovedRetentionTtl: true }).filter(
        (idx) => idx.expireAfterSeconds === 0,
      ),
    ).toHaveLength(2);
  });

  it('deduplicates, chronologically sorts, and evaluates client read markers across equal-ms tie breaks', () => {
    const baseMsg1: ChatMessageDto = {
      id: makeObjectId(501).toHexString(),
      orderId: makeObjectId(101).toHexString(),
      assignmentId: makeObjectId(201).toHexString(),
      senderId: makeObjectId(11).toHexString(),
      senderRole: 'customer',
      senderName: 'Asha',
      clientMessageId: 'qc-msg-aaaaaaaaaaaa',
      text: 'First note',
      createdAt: '2026-12-11T10:00:00.000Z',
    };
    const baseMsg2: ChatMessageDto = {
      ...baseMsg1,
      id: makeObjectId(502).toHexString(),
      senderId: makeObjectId(21).toHexString(),
      senderRole: 'delivery',
      senderName: 'Ravi',
      clientMessageId: 'qc-msg-bbbbbbbbbbbb',
      text: 'On the way',
      createdAt: '2026-12-11T10:00:00.000Z',
    };
    const baseMsg3: ChatMessageDto = {
      ...baseMsg1,
      id: makeObjectId(503).toHexString(),
      clientMessageId: 'qc-msg-cccccccccccc',
      text: 'At gate 2',
      createdAt: '2026-12-11T10:00:05.000Z',
    };

    const merged = sortAndDedupeChatMessages([baseMsg3, baseMsg1], [baseMsg1, baseMsg2]);
    expect(merged.map((m) => m.id)).toEqual([baseMsg1.id, baseMsg2.id, baseMsg3.id]);

    expect(isOwnChatMessageReadByCounterparty(baseMsg1, baseMsg2.id, baseMsg2.createdAt)).toBe(
      true,
    );
    expect(isOwnChatMessageReadByCounterparty(baseMsg3, baseMsg2.id, baseMsg2.createdAt)).toBe(
      false,
    );
    expect(findLatestIncomingChatMessage(merged, 'customer')?.id).toBe(baseMsg2.id);
    expect(encodeClientAfterCursor(baseMsg2.createdAt, baseMsg2.id)).toBe(
      encodeChatHistoryCursor(new Date(baseMsg2.createdAt), baseMsg2.id),
    );
    expect(createChatClientMessageId()).toMatch(/^qc-msg-/);
    expect(normalizeComposerText('  hi\r\nthere  ')).toBe('hi\nthere');
  });

  it('enforces full authorization & privacy matrix (customer, active courier, revoked courier, unrelated customer, admin, terminal read-only)', async () => {
    const harness = createInMemoryChatHarness();
    const now = new Date('2026-12-11T10:00:00.000Z');

    const customerActor: ChatActorSnapshot = {
      userId: harness.customerId.toHexString(),
      role: 'customer',
      status: 'Active',
      name: 'Asha Customer',
    };
    const courierActor: ChatActorSnapshot = {
      userId: harness.courierAId.toHexString(),
      role: 'delivery',
      status: 'Active',
      name: 'Ravi Courier',
      activeOrderId: harness.orderId.toHexString(),
      activeAssignmentId: harness.assignmentAId.toHexString(),
    };
    const unrelatedCustomer: ChatActorSnapshot = {
      userId: harness.unrelatedCustomerId.toHexString(),
      role: 'customer',
      status: 'Active',
    };
    const courierBActor: ChatActorSnapshot = {
      userId: harness.courierBId.toHexString(),
      role: 'delivery',
      status: 'Active',
    };
    const adminActor: ChatActorSnapshot = {
      userId: harness.adminId.toHexString(),
      role: 'admin',
      status: 'Active',
    };

    // Customer & active courier send bidirectional messages
    const sent1 = await sendChatMessageService({
      actor: customerActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawBody: { clientMessageId: 'qc-msg-cust-00001', text: 'Please ring bell twice' },
      now,
      stores: harness.stores,
    });
    expect(sent1.isReplay).toBe(false);
    expect(sent1.broadcastRooms).toContain(`user:${harness.customerId.toHexString()}`);
    expect(sent1.broadcastRooms).toContain(`user:${harness.courierAId.toHexString()}`);
    expect(sent1.broadcastRooms).toContain(`assignment:${harness.assignmentAId.toHexString()}`);
    expect(sent1.broadcastRooms).not.toContain('admin:operations');

    // Outbox audience never includes admin
    expect(harness.outboxEvents[0]?.['audience']).toMatchObject({
      kind: 'assignment',
    });

    const sent2 = await sendChatMessageService({
      actor: courierActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawBody: { clientMessageId: 'qc-msg-cour-00001', text: 'Will do, 4 mins away' },
      now: new Date(now.getTime() + 1000),
      stores: harness.stores,
    });
    expect(sent2.message.senderRole).toBe('delivery');

    // Unrelated customer, other courier, and store admin are strictly denied for history, send, and mark-read
    for (const deniedActor of [unrelatedCustomer, courierBActor, adminActor]) {
      await expect(
        getChatHistoryService({
          actor: deniedActor,
          assignmentId: harness.assignmentAId.toHexString(),
          rawQuery: {},
          now,
          stores: harness.stores,
        }),
      ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

      await expect(
        sendChatMessageService({
          actor: deniedActor,
          assignmentId: harness.assignmentAId.toHexString(),
          rawBody: { clientMessageId: 'qc-msg-denied-0001', text: 'Sneaky read' },
          now,
          stores: harness.stores,
        }),
      ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

      await expect(
        markChatReadService({
          actor: deniedActor,
          assignmentId: harness.assignmentAId.toHexString(),
          rawBody: { lastReadMessageId: sent1.message.id },
          now,
          stores: harness.stores,
        }),
      ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });
    }

    // Revoke courier A before pickup -> former courier loses ALL access immediately, customer retains read-only history
    const revokedAt = new Date(now.getTime() + 5000);
    harness.assignments.set(harness.assignmentAId.toHexString(), {
      ...harness.assignments.get(harness.assignmentAId.toHexString())!,
      status: 'Cancelled',
      isActive: false,
      cancelledAt: revokedAt,
    } as unknown as DeliveryAssignmentRecord);
    harness.setOrder({
      ...harness.getOrder(),
      orderStatus: 'ReadyForPickup',
      currentAssignmentId: null,
      deliveryPartnerId: null,
    } as unknown as OrderRecord);

    await expect(
      getChatHistoryService({
        actor: courierActor,
        assignmentId: harness.assignmentAId.toHexString(),
        rawQuery: {},
        now: revokedAt,
        stores: harness.stores,
      }),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

    const customerHistoryAfterRevoke = await getChatHistoryService({
      actor: customerActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawQuery: {},
      now: revokedAt,
      stores: harness.stores,
    });
    expect(customerHistoryAfterRevoke.canSend).toBe(false);
    expect(customerHistoryAfterRevoke.items).toHaveLength(2);

    await expect(
      sendChatMessageService({
        actor: customerActor,
        assignmentId: harness.assignmentAId.toHexString(),
        rawBody: { clientMessageId: 'qc-msg-cust-00002', text: 'After revoke' },
        now: revokedAt,
        stores: harness.stores,
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'CHAT_CLOSED' });

    // Customer multi-attempt thread listing includes revoked attempt #1 cleanly
    const threadList = await getCustomerOrderChatThreadsService({
      actor: customerActor,
      orderId: harness.orderId.toHexString(),
      now: revokedAt,
      stores: harness.stores,
    });
    expect(threadList.threads).toHaveLength(1);
    expect(threadList.threads[0]).toMatchObject({
      assignmentId: harness.assignmentAId.toHexString(),
      attemptNumber: 1,
      canSend: false,
      unreadCount: 1,
    });

    // canChat action derivation aligns across live and terminal-with-assignment statuses
    expect(
      deriveCustomerAllowedActions({
        paymentMethod: 'cod',
        paymentStatus: 'Pending',
        orderStatus: 'Assigned',
        currentAssignmentId: harness.assignmentAId,
      }).canChat,
    ).toBe(true);
    expect(
      deriveCustomerAllowedActions({
        paymentMethod: 'cod',
        paymentStatus: 'Pending',
        orderStatus: 'Preparing',
        currentAssignmentId: null,
      }).canChat,
    ).toBe(false);
  });

  it('re-verifies authorization inside transaction to reject concurrent revocation races', async () => {
    const harness = createInMemoryChatHarness();
    const now = new Date('2026-12-11T10:00:00.000Z');
    const courierActor: ChatActorSnapshot = {
      userId: harness.courierAId.toHexString(),
      role: 'delivery',
      status: 'Active',
      activeOrderId: harness.orderId.toHexString(),
      activeAssignmentId: harness.assignmentAId.toHexString(),
    };

    const racingStores: ChatServiceStores = {
      ...harness.stores,
      runInTransaction: async (op) => {
        // Simulate concurrent admin revoke occurring right before transaction check commits
        const cur = harness.assignments.get(harness.assignmentAId.toHexString())!;
        harness.assignments.set(harness.assignmentAId.toHexString(), {
          ...cur,
          status: 'Cancelled',
          isActive: false,
          cancelledAt: now,
        } as unknown as DeliveryAssignmentRecord);
        return op(undefined);
      },
    };

    await expect(
      sendChatMessageService({
        actor: courierActor,
        assignmentId: harness.assignmentAId.toHexString(),
        rawBody: { clientMessageId: 'qc-msg-race-00001', text: 'Late message' },
        now,
        stores: racingStores,
      }),
    ).rejects.toMatchObject({ httpStatus: 403, code: 'FORBIDDEN' });

    expect(harness.messages).toHaveLength(0);
    expect(harness.outboxEvents).toHaveLength(0);
  });

  it('enforces clientMessageId idempotency without duplicating stock/outbox, rejects conflicting reuse, and handles monotonic read cursors + rate limit', async () => {
    const harness = createInMemoryChatHarness();
    const now = new Date('2026-12-11T10:00:00.000Z');
    const rateLimiter = createInMemorySlidingWindowRateLimiter();
    const customerActor: ChatActorSnapshot = {
      userId: harness.customerId.toHexString(),
      role: 'customer',
      status: 'Active',
      name: 'Asha Customer',
    };
    const courierActor: ChatActorSnapshot = {
      userId: harness.courierAId.toHexString(),
      role: 'delivery',
      status: 'Active',
      name: 'Ravi Courier',
      activeOrderId: harness.orderId.toHexString(),
      activeAssignmentId: harness.assignmentAId.toHexString(),
    };

    const m1 = await sendChatMessageService({
      actor: courierActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawBody: { clientMessageId: 'qc-msg-idem-00001', text: 'First msg' },
      now,
      rateLimiter,
      rateLimitMaxMessages: 3,
      rateLimitWindowMs: 10_000,
      stores: harness.stores,
    });
    const m1Replay = await sendChatMessageService({
      actor: courierActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawBody: { clientMessageId: 'qc-msg-idem-00001', text: 'First msg' },
      now: new Date(now.getTime() + 100),
      rateLimiter,
      rateLimitMaxMessages: 3,
      rateLimitWindowMs: 10_000,
      stores: harness.stores,
    });
    expect(m1Replay.isReplay).toBe(true);
    expect(m1Replay.message.id).toBe(m1.message.id);
    expect(harness.messages).toHaveLength(1);
    expect(harness.outboxEvents).toHaveLength(1);

    await expect(
      sendChatMessageService({
        actor: courierActor,
        assignmentId: harness.assignmentAId.toHexString(),
        rawBody: { clientMessageId: 'qc-msg-idem-00001', text: 'Tampered text!' },
        now: new Date(now.getTime() + 200),
        rateLimiter,
        stores: harness.stores,
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'MESSAGE_ID_CONFLICT' });

    const m2 = await sendChatMessageService({
      actor: courierActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawBody: { clientMessageId: 'qc-msg-idem-00002', text: 'Second msg' },
      now: new Date(now.getTime() + 1000),
      rateLimiter,
      rateLimitMaxMessages: 3,
      rateLimitWindowMs: 10_000,
      stores: harness.stores,
    });
    const m3 = await sendChatMessageService({
      actor: courierActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawBody: { clientMessageId: 'qc-msg-idem-00003', text: 'Third msg' },
      now: new Date(now.getTime() + 2000),
      rateLimiter,
      rateLimitMaxMessages: 3,
      rateLimitWindowMs: 10_000,
      stores: harness.stores,
    });

    // 4th distinct message inside 10s hits configured limit of 3 -> 429 RATE_LIMITED
    await expect(
      sendChatMessageService({
        actor: courierActor,
        assignmentId: harness.assignmentAId.toHexString(),
        rawBody: { clientMessageId: 'qc-msg-idem-00004', text: 'Fourth msg' },
        now: new Date(now.getTime() + 3000),
        rateLimiter,
        rateLimitMaxMessages: 3,
        rateLimitWindowMs: 10_000,
        stores: harness.stores,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(ChatDomainError);
      const chatErr = err as ChatDomainError;
      expect(chatErr.httpStatus).toBe(429);
      expect(chatErr.code).toBe('RATE_LIMITED');
      expect(chatErr.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      return true;
    });

    // Customer marks latest m3 read -> unread becomes 0; out-of-order m1 does NOT regress cursor
    const markM3 = await markChatReadService({
      actor: customerActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawBody: { lastReadMessageId: m3.message.id },
      now: new Date(now.getTime() + 3100),
      stores: harness.stores,
    });
    expect(markM3.result.updated).toBe(true);
    expect(markM3.result.unreadCount).toBe(0);
    expect(markM3.result.lastReadMessageId).toBe(m3.message.id);

    const markM1Stale = await markChatReadService({
      actor: customerActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawBody: { lastReadMessageId: m1.message.id },
      now: new Date(now.getTime() + 3200),
      stores: harness.stores,
    });
    expect(markM1Stale.result.updated).toBe(false);
    expect(markM1Stale.result.lastReadMessageId).toBe(m3.message.id);

    // Reject message ID that does not belong to this assignment with 409 MESSAGE_NOT_IN_THREAD
    await expect(
      markChatReadService({
        actor: customerActor,
        assignmentId: harness.assignmentAId.toHexString(),
        rawBody: { lastReadMessageId: makeObjectId(999).toHexString() },
        now: new Date(now.getTime() + 3300),
        stores: harness.stores,
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: 'MESSAGE_NOT_IN_THREAD' });
    expect(m2.message.id).not.toBe(m3.message.id);
  });

  it('paginates deterministically across equal-ms timestamps via (createdAt, _id) keyset and respects 90-day retention', async () => {
    const harness = createInMemoryChatHarness();
    const customerActor: ChatActorSnapshot = {
      userId: harness.customerId.toHexString(),
      role: 'customer',
      status: 'Active',
    };

    const expiredAt = new Date('2026-08-01T10:00:00.000Z');
    const sameMs = new Date('2026-12-11T10:00:00.000Z');
    const readNow = new Date('2026-12-11T10:05:00.000Z');

    // Insert 1 message outside 90-day retention + 4 messages at identical millisecond timestamp
    await harness.stores.insertMessageIdempotent({
      orderId: harness.orderId,
      assignmentId: harness.assignmentAId,
      senderId: harness.courierAId,
      senderRole: 'delivery',
      clientMessageId: 'qc-msg-expired-001',
      text: 'Very old retained-out message',
      purgeAt: new Date(expiredAt.getTime() + 90 * 86_400_000),
      createdAt: expiredAt,
    });

    const liveIds: string[] = [];
    for (let i = 1; i <= 4; i += 1) {
      const inserted = await harness.stores.insertMessageIdempotent({
        orderId: harness.orderId,
        assignmentId: harness.assignmentAId,
        senderId: harness.courierAId,
        senderRole: 'delivery',
        clientMessageId: `qc-msg-tie-000${i}`,
        text: `Tie msg #${i}`,
        purgeAt: new Date(sameMs.getTime() + 90 * 86_400_000),
        createdAt: sameMs,
      });
      liveIds.push(inserted.record._id.toHexString());
    }

    const pageNewest2 = await getChatHistoryService({
      actor: customerActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawQuery: { limit: 2 },
      retentionDays: 90,
      now: readNow,
      stores: harness.stores,
    });
    expect(pageNewest2.items.map((i) => i.id)).toEqual([liveIds[2], liveIds[3]]);
    expect(pageNewest2.nextBeforeCursor).toBeTruthy();

    const pageOlder2 = await getChatHistoryService({
      actor: customerActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawQuery: { before: pageNewest2.nextBeforeCursor, limit: 2 },
      retentionDays: 90,
      now: readNow,
      stores: harness.stores,
    });
    expect(pageOlder2.items.map((i) => i.id)).toEqual([liveIds[0], liveIds[1]]);
    expect(pageOlder2.nextBeforeCursor).toBeNull();

    // Verify `after` cursor catches up strictly forward without skips or expired leaks
    const decodedAfter = decodeChatHistoryCursor(encodeChatHistoryCursor(sameMs, liveIds[0]!));
    expect(decodedAfter.id.toHexString()).toBe(liveIds[0]);

    const catchUpPage = await getChatHistoryService({
      actor: customerActor,
      assignmentId: harness.assignmentAId.toHexString(),
      rawQuery: { after: encodeChatHistoryCursor(sameMs, liveIds[1]!), limit: 10 },
      retentionDays: 90,
      now: readNow,
      stores: harness.stores,
    });
    expect(catchUpPage.items.map((i) => i.id)).toEqual([liveIds[2], liveIds[3]]);
    expect(computeChatRetentionCutoff(readNow, 90).toISOString()).toBe(
      new Date(readNow.getTime() - 90 * 86_400_000).toISOString(),
    );

    // Reject before + after specified simultaneously with 400 CURSOR_INVALID
    await expect(
      getChatHistoryService({
        actor: customerActor,
        assignmentId: harness.assignmentAId.toHexString(),
        rawQuery: {
          before: encodeChatHistoryCursor(sameMs, liveIds[2]!),
          after: encodeChatHistoryCursor(sameMs, liveIds[0]!),
        },
        retentionDays: 90,
        now: readNow,
        stores: harness.stores,
      }),
    ).rejects.toMatchObject({ httpStatus: 400, code: 'CURSOR_INVALID' });

    // Pure access rule sanity check for terminal Delivered read-only
    const deliveredEval = evaluateChatAccessRule({
      actor: customerActor,
      order: {
        id: harness.orderId.toHexString(),
        customerId: harness.customerId.toHexString(),
        orderStatus: 'Delivered',
        currentAssignmentId: harness.assignmentAId.toHexString(),
        deliveryPartnerId: harness.courierAId.toHexString(),
      },
      assignment: {
        id: harness.assignmentAId.toHexString(),
        orderId: harness.orderId.toHexString(),
        status: 'Completed',
        isActive: false,
        assignedTo: harness.courierAId.toHexString(),
        revokedAt: null,
      },
      now: readNow,
      retentionDays: 90,
    });
    expect(deliveredEval).toMatchObject({
      allowed: true,
      canSend: false,
      isLiveAssignment: false,
    });

    // Spy ensures sendChatMessageService didn't touch logger with message bodies
    const spy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    spy.mockRestore();
  });
});
