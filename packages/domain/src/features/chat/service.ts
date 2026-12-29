import {
  CHAT_DEFAULT_RATE_LIMIT_MAX_MESSAGES,
  CHAT_DEFAULT_RATE_LIMIT_WINDOW_MS,
  CHAT_DEFAULT_RETENTION_DAYS,
  ChatHistoryQuerySchema,
  MarkChatReadInputSchema,
  ObjectIdSchema,
  SendChatMessageInputSchema,
  SocketChatReadUpdatedPayloadSchema,
  buildAssignmentRoom,
  buildUserRoom,
  type ChatHistoryResponseDto,
  type ChatMessageDto,
  type ChatThreadSummaryDto,
  type MarkChatReadResultDto,
  type SocketChatReadUpdatedPayload,
  type UserRole,
  type UserStatus,
} from '@quickcart/contracts';
import {
  countRecentChatMessagesBySenderSince,
  countUnreadChatMessagesForUser,
  enqueueEventOutbox,
  findChatMessageByClientKeyLean,
  findChatMessageByIdInAssignmentLean,
  findDeliveryAssignmentByIdLean,
  findOrderByIdLean,
  findUsersByIdsMap,
  insertChatMessageIdempotent,
  listAssignmentsByOrderIdLean,
  listChatMessagesPage,
  listChatReadStatesForAssignmentLean,
  listChatReadStatesForUserAssignmentsLean,
  upsertMonotonicChatReadStateAtomic,
  withTransaction,
  type ChatKeysetCursor,
  type ChatMessageRecord,
  type ChatReadStateRecord,
  type DeliveryAssignmentRecord,
  type InsertChatMessageInput,
  type InsertChatMessageResult,
  type ListChatMessagesPageResult,
  type OrderRecord,
  type PersistenceSession,
  type UpsertMonotonicChatReadStateInput,
  type UpsertMonotonicChatReadStateResult,
} from '@quickcart/persistence';
import { Types } from 'mongoose';
import {
  createInMemorySlidingWindowRateLimiter,
  type RateLimiter,
} from '../identity/rate-limit.js';
import { decodeChatHistoryCursor, encodeChatHistoryCursor } from './cursor.js';
import {
  toChatHistoryResponseDto,
  toChatMessageDto,
  toChatThreadSummaryDto,
  toMarkChatReadResultDto,
} from './dto.js';
import { ChatDomainError } from './errors.js';
import {
  computeChatPurgeAt,
  computeChatRetentionCutoff,
  evaluateChatAccessRule,
  isWithinChatRetention,
  type ChatAccessEvaluationResult,
} from './rules.js';

export interface ChatActorSnapshot {
  userId: string;
  role: UserRole;
  status: UserStatus;
  name?: string;
  activeOrderId?: string | null;
  activeAssignmentId?: string | null;
}

export interface ChatUserSummarySnapshot {
  _id: Types.ObjectId;
  name: string;
  role: UserRole;
  status: UserStatus;
  activeOrderId?: Types.ObjectId | null;
  activeAssignmentId?: Types.ObjectId | null;
}

export interface ChatServiceStores {
  runInTransaction: <T>(
    operation: (session: PersistenceSession | undefined) => Promise<T>,
  ) => Promise<T>;
  findAssignmentById: (
    assignmentId: string,
    session?: PersistenceSession,
  ) => Promise<DeliveryAssignmentRecord | null>;
  listAssignmentsByOrderId: (
    orderId: string,
    session?: PersistenceSession,
  ) => Promise<DeliveryAssignmentRecord[]>;
  findOrderById: (orderId: string, session?: PersistenceSession) => Promise<OrderRecord | null>;
  findUsersByIds: (
    ids: readonly string[],
    session?: PersistenceSession,
  ) => Promise<Map<string, ChatUserSummarySnapshot>>;
  findMessageByClientKey: (
    assignmentId: Types.ObjectId,
    senderId: Types.ObjectId,
    clientMessageId: string,
    session?: PersistenceSession,
  ) => Promise<ChatMessageRecord | null>;
  findMessageByIdInAssignment: (
    assignmentId: Types.ObjectId,
    messageId: Types.ObjectId,
    session?: PersistenceSession,
  ) => Promise<ChatMessageRecord | null>;
  countRecentMessagesBySenderSince: (
    senderId: Types.ObjectId,
    sinceDate: Date,
    assignmentId: Types.ObjectId,
    session?: PersistenceSession,
  ) => Promise<number>;
  insertMessageIdempotent: (
    input: InsertChatMessageInput,
    session?: PersistenceSession,
  ) => Promise<InsertChatMessageResult>;
  listMessagesPage: (
    input: {
      assignmentId: Types.ObjectId;
      retentionCutoff: Date;
      limit: number;
      before?: ChatKeysetCursor;
      after?: ChatKeysetCursor;
    },
    session?: PersistenceSession,
  ) => Promise<ListChatMessagesPageResult>;
  listReadStatesForAssignment: (
    assignmentId: Types.ObjectId,
    session?: PersistenceSession,
  ) => Promise<ChatReadStateRecord[]>;
  listReadStatesForUserAssignments: (
    userId: Types.ObjectId,
    assignmentIds: readonly Types.ObjectId[],
    session?: PersistenceSession,
  ) => Promise<ChatReadStateRecord[]>;
  countUnreadForUser: (
    params: {
      assignmentId: Types.ObjectId;
      userId: Types.ObjectId;
      retentionCutoff: Date;
      lastReadMessageAt: Date | null;
      lastReadMessageId: Types.ObjectId | null;
    },
    session?: PersistenceSession,
  ) => Promise<number>;
  upsertMonotonicReadState: (
    input: UpsertMonotonicChatReadStateInput,
    session?: PersistenceSession,
  ) => Promise<UpsertMonotonicChatReadStateResult>;
  enqueueOutboxEvent: (
    input: Parameters<typeof enqueueEventOutbox>[0],
    session?: PersistenceSession,
  ) => Promise<unknown>;
}

const DEFAULT_CHAT_SERVICE_STORES: ChatServiceStores = {
  runInTransaction: (operation) => withTransaction(operation),
  findAssignmentById: (assignmentId, session) =>
    findDeliveryAssignmentByIdLean(assignmentId, session),
  listAssignmentsByOrderId: (orderId, session) => listAssignmentsByOrderIdLean(orderId, session),
  findOrderById: (orderId, session) => findOrderByIdLean(orderId, session),
  findUsersByIds: async (ids, session) => {
    const objectIds = ids
      .filter((id) => Types.ObjectId.isValid(id))
      .map((id) => new Types.ObjectId(id));
    const usersMap = await findUsersByIdsMap(objectIds, session);
    const result = new Map<string, ChatUserSummarySnapshot>();
    for (const [id, user] of usersMap.entries()) {
      result.set(id, {
        _id: user._id,
        name: user.name,
        role: user.role,
        status: user.status,
        activeOrderId: user.activeOrderId,
        activeAssignmentId: user.activeAssignmentId,
      });
    }
    return result;
  },
  findMessageByClientKey: (assignmentId, senderId, clientMessageId, session) =>
    findChatMessageByClientKeyLean(assignmentId, senderId, clientMessageId, session),
  findMessageByIdInAssignment: (assignmentId, messageId, session) =>
    findChatMessageByIdInAssignmentLean(assignmentId, messageId, session),
  countRecentMessagesBySenderSince: (senderId, sinceDate, assignmentId, session) =>
    countRecentChatMessagesBySenderSince(senderId, sinceDate, assignmentId, session),
  insertMessageIdempotent: (input, session) => insertChatMessageIdempotent(input, session),
  listMessagesPage: (input, session) => listChatMessagesPage(input, session),
  listReadStatesForAssignment: (assignmentId, session) =>
    listChatReadStatesForAssignmentLean(assignmentId, session),
  listReadStatesForUserAssignments: (userId, assignmentIds, session) =>
    listChatReadStatesForUserAssignmentsLean(userId, assignmentIds, session),
  countUnreadForUser: (params, session) => countUnreadChatMessagesForUser(params, session),
  upsertMonotonicReadState: (input, session) => upsertMonotonicChatReadStateAtomic(input, session),
  enqueueOutboxEvent: (input, session) => enqueueEventOutbox(input, session),
};

const defaultChatRateLimiter = createInMemorySlidingWindowRateLimiter();

export interface ChatPolicyOptions {
  retentionDays?: number;
  rateLimitMaxMessages?: number;
  rateLimitWindowMs?: number;
  now?: Date;
  correlationId?: string;
  rateLimiter?: RateLimiter;
  stores?: Partial<ChatServiceStores>;
}

function mergeStores(overrides?: Partial<ChatServiceStores>): ChatServiceStores {
  return {
    ...DEFAULT_CHAT_SERVICE_STORES,
    ...overrides,
  };
}

function assertValidObjectId(rawId: string, label: string): Types.ObjectId {
  const parsed = ObjectIdSchema.safeParse(rawId);
  if (!parsed.success) {
    throw new ChatDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: `${label} must be a valid identifier.`,
    });
  }
  return new Types.ObjectId(parsed.data);
}

function assertAccessAllowed(
  evaluation: ChatAccessEvaluationResult,
): asserts evaluation is Extract<ChatAccessEvaluationResult, { allowed: true }> {
  if (!evaluation.allowed) {
    throw new ChatDomainError({
      httpStatus: evaluation.httpStatus,
      code: evaluation.code,
      message: evaluation.message,
    });
  }
}

function evaluateActorAccessForRecords(params: {
  actor: ChatActorSnapshot;
  order: OrderRecord;
  assignment: DeliveryAssignmentRecord;
  now: Date;
  retentionDays: number;
}): Extract<ChatAccessEvaluationResult, { allowed: true }> {
  const evaluation = evaluateChatAccessRule({
    actor: params.actor,
    order: {
      id: params.order._id.toHexString(),
      customerId: params.order.customerId.toHexString(),
      orderStatus: params.order.orderStatus,
      currentAssignmentId: params.order.currentAssignmentId?.toHexString() ?? null,
      deliveryPartnerId: params.order.deliveryPartnerId?.toHexString() ?? null,
    },
    assignment: {
      id: params.assignment._id.toHexString(),
      orderId: params.assignment.orderId.toHexString(),
      status: params.assignment.status,
      isActive: params.assignment.isActive,
      assignedTo: params.assignment.assignedTo?.toHexString() ?? null,
      revokedAt: params.assignment.cancelledAt,
    },
    now: params.now,
    retentionDays: params.retentionDays,
  });
  assertAccessAllowed(evaluation);
  return evaluation;
}

function resolveDisplayName(
  usersMap: Map<string, ChatUserSummarySnapshot>,
  userId: string | null,
  fallbackLabel: string,
): string | null {
  if (!userId) {
    return null;
  }
  const user = usersMap.get(userId);
  return user?.name ?? fallbackLabel;
}

function resolveLiveNotificationRooms(params: {
  order: OrderRecord;
  assignment: DeliveryAssignmentRecord;
  isLiveAssignment: boolean;
}): string[] {
  const assignmentId = params.assignment._id.toHexString();
  const customerId = params.order.customerId.toHexString();
  const courierId = params.assignment.assignedTo?.toHexString() ?? null;

  const rooms = new Set<string>([buildUserRoom(customerId)]);
  if (params.isLiveAssignment) {
    rooms.add(buildAssignmentRoom(assignmentId));
    if (courierId) {
      rooms.add(buildUserRoom(courierId));
    }
  }
  // Strict privacy invariant: admin:operations is NEVER added to chat rooms.
  return Array.from(rooms);
}

/**
 * Resolves customer-owned active and historical assignment chat threads for `C12 /orders/[id]/chat`
 * cleanly inside the server page loader without introducing a 4th REST endpoint.
 */
export async function getCustomerOrderChatThreadsService(
  input: {
    actor: ChatActorSnapshot;
    orderId: string;
  } & ChatPolicyOptions,
): Promise<{
  order: OrderRecord;
  threads: ChatThreadSummaryDto[];
}> {
  const now = input.now ?? new Date();
  const retentionDays = input.retentionDays ?? CHAT_DEFAULT_RETENTION_DAYS;
  const stores = mergeStores(input.stores);

  if (input.actor.role !== 'customer') {
    throw new ChatDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Only customers may open the customer order chat page.',
    });
  }
  if (input.actor.status !== 'Active') {
    throw new ChatDomainError({
      httpStatus: 403,
      code: input.actor.status === 'Suspended' ? 'ACCOUNT_SUSPENDED' : 'ACCOUNT_NOT_ACTIVE',
      message: 'Active customer account is required.',
    });
  }

  const orderId = assertValidObjectId(input.orderId, 'orderId');
  const order = await stores.findOrderById(orderId.toHexString());
  if (!order) {
    throw new ChatDomainError({
      httpStatus: 404,
      code: 'NOT_FOUND',
      message: 'Order was not found.',
    });
  }
  if (order.customerId.toHexString() !== input.actor.userId) {
    throw new ChatDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'You are not authorized to access conversations for this order.',
    });
  }

  const allAssignments = await stores.listAssignmentsByOrderId(order._id.toHexString());
  // Only assignments that actually had an assigned courier (or currently hold one) carry conversations.
  const conversationAssignments = allAssignments.filter(
    (assignment) => assignment.assignedTo !== null,
  );
  const courierIds = conversationAssignments
    .map((assignment) => assignment.assignedTo?.toHexString())
    .filter((id): id is string => Boolean(id));

  const retentionCutoff = computeChatRetentionCutoff(now, retentionDays);
  const customerObjectId = new Types.ObjectId(input.actor.userId);

  const [usersMap, customerReadStates] = await Promise.all([
    courierIds.length > 0
      ? stores.findUsersByIds(courierIds)
      : Promise.resolve(new Map<string, ChatUserSummarySnapshot>()),
    stores.listReadStatesForUserAssignments(
      customerObjectId,
      conversationAssignments.map((assignment) => assignment._id),
    ),
  ]);

  const selfReadMap = new Map<string, ChatReadStateRecord>();
  for (const state of customerReadStates) {
    selfReadMap.set(state.assignmentId.toHexString(), state);
  }

  const threads: ChatThreadSummaryDto[] = [];
  for (const assignment of conversationAssignments) {
    const access = evaluateActorAccessForRecords({
      actor: input.actor,
      order,
      assignment,
      now,
      retentionDays,
    });
    const assignmentIdHex = assignment._id.toHexString();
    const selfRead = selfReadMap.get(assignmentIdHex) ?? null;

    const allReadStates = await stores.listReadStatesForAssignment(assignment._id);
    const courierIdHex = assignment.assignedTo?.toHexString() ?? null;
    const counterpartyRead = courierIdHex
      ? (allReadStates.find((state) => state.userId.toHexString() === courierIdHex) ?? null)
      : null;

    const unreadCount = await stores.countUnreadForUser({
      assignmentId: assignment._id,
      userId: customerObjectId,
      retentionCutoff,
      lastReadMessageAt: selfRead?.lastReadMessageAt ?? null,
      lastReadMessageId: selfRead?.lastReadMessageId ?? null,
    });

    threads.push(
      toChatThreadSummaryDto({
        order,
        assignment,
        counterpartyName: resolveDisplayName(usersMap, courierIdHex, 'Assigned Courier'),
        canSend: access.canSend,
        readOnlyReason: access.readOnlyReason,
        retentionCutoff,
        unreadCount,
        selfReadState: selfRead,
        counterpartyReadState: counterpartyRead,
      }),
    );
  }

  // Order newest/active attempt first so customer immediately lands on the current or latest courier thread.
  threads.sort((left, right) => right.attemptNumber - left.attemptNumber);

  return {
    order,
    threads,
  };
}

/**
 * API-063 GET /api/chat/[assignmentId]
 */
export async function getChatHistoryService(
  input: {
    actor: ChatActorSnapshot;
    assignmentId: string;
    rawQuery: unknown;
  } & ChatPolicyOptions,
): Promise<ChatHistoryResponseDto> {
  const now = input.now ?? new Date();
  const retentionDays = input.retentionDays ?? CHAT_DEFAULT_RETENTION_DAYS;
  const stores = mergeStores(input.stores);

  if (input.actor.role === 'admin') {
    throw new ChatDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Store administrators cannot read private customer-courier chat.',
    });
  }

  const assignmentId = assertValidObjectId(input.assignmentId, 'assignmentId');

  const parsedQuery = ChatHistoryQuerySchema.safeParse(input.rawQuery ?? {});
  if (!parsedQuery.success) {
    const firstIssue = parsedQuery.error.issues[0];
    throw new ChatDomainError({
      httpStatus: 400,
      code: 'CURSOR_INVALID',
      message: firstIssue?.message ?? 'Invalid chat history pagination parameters.',
    });
  }

  const decodedBefore = parsedQuery.data.before
    ? decodeChatHistoryCursor(parsedQuery.data.before)
    : undefined;
  const decodedAfter = parsedQuery.data.after
    ? decodeChatHistoryCursor(parsedQuery.data.after)
    : undefined;

  const assignment = await stores.findAssignmentById(assignmentId.toHexString());
  if (!assignment) {
    throw new ChatDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found.',
    });
  }

  const order = await stores.findOrderById(assignment.orderId.toHexString());
  if (!order) {
    throw new ChatDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Associated order was not found.',
    });
  }

  const access = evaluateActorAccessForRecords({
    actor: input.actor,
    order,
    assignment,
    now,
    retentionDays,
  });

  const actorObjectId = new Types.ObjectId(input.actor.userId);
  const [page, readStates] = await Promise.all([
    stores.listMessagesPage({
      assignmentId: assignment._id,
      retentionCutoff: access.retentionCutoff,
      limit: parsedQuery.data.limit,
      ...(decodedBefore ? { before: decodedBefore } : {}),
      ...(decodedAfter ? { after: decodedAfter } : {}),
    }),
    stores.listReadStatesForAssignment(assignment._id),
  ]);

  const selfReadState =
    readStates.find((state) => state.userId.toHexString() === input.actor.userId) ?? null;
  const counterpartyReadState = access.counterpartyId
    ? (readStates.find((state) => state.userId.toHexString() === access.counterpartyId) ?? null)
    : null;

  const userIdsToResolve = new Set<string>([order.customerId.toHexString()]);
  if (assignment.assignedTo) {
    userIdsToResolve.add(assignment.assignedTo.toHexString());
  }
  for (const item of page.items) {
    userIdsToResolve.add(item.senderId.toHexString());
  }

  const [usersMap, unreadCount] = await Promise.all([
    stores.findUsersByIds(Array.from(userIdsToResolve)),
    stores.countUnreadForUser({
      assignmentId: assignment._id,
      userId: actorObjectId,
      retentionCutoff: access.retentionCutoff,
      lastReadMessageAt: selfReadState?.lastReadMessageAt ?? null,
      lastReadMessageId: selfReadState?.lastReadMessageId ?? null,
    }),
  ]);

  const itemDtos = page.items.map((record) =>
    toChatMessageDto(
      record,
      resolveDisplayName(
        usersMap,
        record.senderId.toHexString(),
        record.senderRole === 'customer' ? 'Customer' : 'Courier',
      ) ?? (record.senderRole === 'customer' ? 'Customer' : 'Courier'),
    ),
  );

  const firstItem = page.items[0];
  const lastItem = page.items[page.items.length - 1];

  const nextBeforeCursor =
    page.hasMoreBefore && firstItem
      ? encodeChatHistoryCursor(firstItem.createdAt, firstItem._id)
      : null;
  const nextAfterCursor =
    page.hasMoreAfter && lastItem
      ? encodeChatHistoryCursor(lastItem.createdAt, lastItem._id)
      : null;

  const summary = toChatThreadSummaryDto({
    order,
    assignment,
    counterpartyName: resolveDisplayName(
      usersMap,
      access.counterpartyId,
      access.participantRole === 'customer' ? 'Assigned Courier' : order.customerName,
    ),
    canSend: access.canSend,
    readOnlyReason: access.readOnlyReason,
    retentionCutoff: access.retentionCutoff,
    unreadCount,
    selfReadState,
    counterpartyReadState,
  });

  return toChatHistoryResponseDto({
    summary,
    items: itemDtos,
    nextBeforeCursor,
    nextAfterCursor,
  });
}

export interface MarkChatReadServiceOutcome {
  result: MarkChatReadResultDto;
  broadcastPayload: SocketChatReadUpdatedPayload;
  broadcastRooms: string[];
}

/**
 * API-064 PATCH /api/chat/[assignmentId]/read
 */
export async function markChatReadService(
  input: {
    actor: ChatActorSnapshot;
    assignmentId: string;
    rawBody: unknown;
    emitOutbox?: boolean;
  } & ChatPolicyOptions,
): Promise<MarkChatReadServiceOutcome> {
  const now = input.now ?? new Date();
  const retentionDays = input.retentionDays ?? CHAT_DEFAULT_RETENTION_DAYS;
  const stores = mergeStores(input.stores);

  if (input.actor.role === 'admin') {
    throw new ChatDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Store administrators cannot mark private chat messages as read.',
    });
  }

  const assignmentId = assertValidObjectId(input.assignmentId, 'assignmentId');
  const parsedBody = MarkChatReadInputSchema.safeParse(input.rawBody);
  if (!parsedBody.success) {
    throw new ChatDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: parsedBody.error.issues[0]?.message ?? 'Invalid read cursor payload.',
    });
  }
  const targetMessageId = new Types.ObjectId(parsedBody.data.lastReadMessageId);
  const actorObjectId = new Types.ObjectId(input.actor.userId);

  const txResult = await stores.runInTransaction(async (session) => {
    const assignment = await stores.findAssignmentById(assignmentId.toHexString(), session);
    if (!assignment) {
      throw new ChatDomainError({
        httpStatus: 404,
        code: 'ASSIGNMENT_NOT_FOUND',
        message: 'Delivery assignment was not found.',
      });
    }

    const order = await stores.findOrderById(assignment.orderId.toHexString(), session);
    if (!order) {
      throw new ChatDomainError({
        httpStatus: 404,
        code: 'ASSIGNMENT_NOT_FOUND',
        message: 'Associated order was not found.',
      });
    }

    const access = evaluateActorAccessForRecords({
      actor: input.actor,
      order,
      assignment,
      now,
      retentionDays,
    });

    const targetMessage = await stores.findMessageByIdInAssignment(
      assignment._id,
      targetMessageId,
      session,
    );
    if (!targetMessage || !isWithinChatRetention(targetMessage.createdAt, access.retentionCutoff)) {
      throw new ChatDomainError({
        httpStatus: 409,
        code: 'MESSAGE_NOT_IN_THREAD',
        message: 'Referenced message was not found in this assignment chat thread.',
      });
    }

    const upsertResult = await stores.upsertMonotonicReadState(
      {
        assignmentId: assignment._id,
        userId: actorObjectId,
        targetMessageId: targetMessage._id,
        targetMessageCreatedAt: targetMessage.createdAt,
        purgeAt: computeChatPurgeAt(now, retentionDays),
      },
      session,
    );

    const unreadCount = await stores.countUnreadForUser(
      {
        assignmentId: assignment._id,
        userId: actorObjectId,
        retentionCutoff: access.retentionCutoff,
        lastReadMessageAt: upsertResult.record.lastReadMessageAt,
        lastReadMessageId: upsertResult.record.lastReadMessageId,
      },
      session,
    );

    const effectiveLastReadId = upsertResult.record.lastReadMessageId ?? targetMessage._id;
    const effectiveReadAt = upsertResult.record.updatedAt ?? now;
    const broadcastRooms = resolveLiveNotificationRooms({
      order,
      assignment,
      isLiveAssignment: access.isLiveAssignment,
    });

    const broadcastPayload = SocketChatReadUpdatedPayloadSchema.parse({
      assignmentId: assignment._id.toHexString(),
      userId: input.actor.userId,
      lastReadMessageId: effectiveLastReadId.toHexString(),
      readAt: effectiveReadAt.toISOString(),
    });

    if (upsertResult.updated && input.emitOutbox !== false) {
      const audienceUsers: string[] = [order.customerId.toHexString()];
      if (access.isLiveAssignment && assignment.assignedTo) {
        audienceUsers.push(assignment.assignedTo.toHexString());
      }

      await stores.enqueueOutboxEvent(
        {
          eventId: `chat.read_updated:${assignment._id.toHexString()}:${input.actor.userId}:${effectiveLastReadId.toHexString()}`,
          eventType: 'chat.read_updated',
          aggregateType: 'DeliveryAssignment',
          aggregateId: assignment._id.toHexString(),
          aggregateVersion: order.version,
          audience: access.isLiveAssignment
            ? {
                kind: 'assignment',
                assignmentId: assignment._id.toHexString(),
                userIds: audienceUsers,
              }
            : {
                kind: 'user',
                userIds: [order.customerId.toHexString()],
              },
          payload: {
            assignmentId: broadcastPayload.assignmentId,
            userId: broadcastPayload.userId,
            lastReadMessageId: broadcastPayload.lastReadMessageId,
            readAt: broadcastPayload.readAt,
            isLiveAssignment: access.isLiveAssignment,
          },
        },
        session,
      );
    }

    return {
      result: toMarkChatReadResultDto({
        assignmentId: assignment._id.toHexString(),
        userId: input.actor.userId,
        lastReadMessageId: effectiveLastReadId.toHexString(),
        readAt: effectiveReadAt,
        unreadCount,
        updated: upsertResult.updated,
      }),
      broadcastPayload,
      broadcastRooms,
    };
  });

  return txResult;
}

export interface SendChatMessageServiceOutcome {
  message: ChatMessageDto;
  isReplay: boolean;
  broadcastRooms: string[];
}

/**
 * Shared Stage 13 message creation service invoked by BOTH REST `API-065 POST /api/chat/[assignmentId]/messages`
 * and Socket.io `send-chat-message`.
 */
export async function sendChatMessageService(
  input: {
    actor: ChatActorSnapshot;
    assignmentId: string;
    rawBody: unknown;
    emitViaOutbox?: boolean;
  } & ChatPolicyOptions,
): Promise<SendChatMessageServiceOutcome> {
  const now = input.now ?? new Date();
  const retentionDays = input.retentionDays ?? CHAT_DEFAULT_RETENTION_DAYS;
  const maxMessages = input.rateLimitMaxMessages ?? CHAT_DEFAULT_RATE_LIMIT_MAX_MESSAGES;
  const windowMs = input.rateLimitWindowMs ?? CHAT_DEFAULT_RATE_LIMIT_WINDOW_MS;
  const stores = mergeStores(input.stores);
  const limiter = input.rateLimiter ?? defaultChatRateLimiter;

  if (input.actor.role === 'admin') {
    throw new ChatDomainError({
      httpStatus: 403,
      code: 'FORBIDDEN',
      message: 'Store administrators cannot send messages in private delivery chat.',
    });
  }

  const assignmentId = assertValidObjectId(input.assignmentId, 'assignmentId');
  const parsedBody = SendChatMessageInputSchema.safeParse(input.rawBody);
  if (!parsedBody.success) {
    throw new ChatDomainError({
      httpStatus: 400,
      code: 'VALIDATION_ERROR',
      message: parsedBody.error.issues[0]?.message ?? 'Invalid chat message payload.',
    });
  }

  const senderObjectId = new Types.ObjectId(input.actor.userId);
  const { clientMessageId, text } = parsedBody.data;

  // 1. Pre-check assignment & order authorization cleanly before touching idempotency / limiter.
  const [preAssignment, existingByClientKey] = await Promise.all([
    stores.findAssignmentById(assignmentId.toHexString()),
    stores.findMessageByClientKey(assignmentId, senderObjectId, clientMessageId),
  ]);

  if (!preAssignment) {
    throw new ChatDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Delivery assignment was not found.',
    });
  }

  const preOrder = await stores.findOrderById(preAssignment.orderId.toHexString());
  if (!preOrder) {
    throw new ChatDomainError({
      httpStatus: 404,
      code: 'ASSIGNMENT_NOT_FOUND',
      message: 'Associated order was not found.',
    });
  }

  const preAccess = evaluateActorAccessForRecords({
    actor: input.actor,
    order: preOrder,
    assignment: preAssignment,
    now,
    retentionDays,
  });

  if (input.actor.role === 'delivery') {
    if (
      input.actor.activeAssignmentId !== undefined &&
      input.actor.activeOrderId !== undefined &&
      (input.actor.activeAssignmentId !== preAssignment._id.toHexString() ||
        input.actor.activeOrderId !== preOrder._id.toHexString())
    ) {
      throw new ChatDomainError({
        httpStatus: 403,
        code: 'FORBIDDEN',
        message: 'Courier active assignment lock does not match this chat thread.',
      });
    }
  }

  if (!preAccess.canSend) {
    throw new ChatDomainError({
      httpStatus: 409,
      code: 'CHAT_CLOSED',
      message: preAccess.readOnlyReason ?? 'Chat is closed for this assignment.',
    });
  }

  // 2. Idempotent clientMessageId replay short-circuit BEFORE rate-limit consumption.
  if (existingByClientKey) {
    if (existingByClientKey.text !== text) {
      throw new ChatDomainError({
        httpStatus: 409,
        code: 'MESSAGE_ID_CONFLICT',
        message: 'clientMessageId has already been used for a different message text.',
      });
    }
    const usersMap = await stores.findUsersByIds([senderObjectId.toHexString()]);
    const senderName =
      input.actor.name ??
      resolveDisplayName(
        usersMap,
        senderObjectId.toHexString(),
        existingByClientKey.senderRole === 'customer' ? preOrder.customerName : 'Assigned Courier',
      ) ??
      (existingByClientKey.senderRole === 'customer' ? 'Customer' : 'Courier');

    return {
      message: toChatMessageDto(existingByClientKey, senderName),
      isReplay: true,
      broadcastRooms: resolveLiveNotificationRooms({
        order: preOrder,
        assignment: preAssignment,
        isLiveAssignment: true,
      }),
    };
  }

  // 3. Enforce per-sender sliding-window rate limit across both in-memory process & persistent store.
  const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));
  const rateLimitKey = `chat:send:${input.actor.userId}:${assignmentId.toHexString()}`;
  const inMemoryCheck = limiter.consume(rateLimitKey, maxMessages, windowSeconds, now);
  if (!inMemoryCheck.allowed) {
    throw new ChatDomainError({
      httpStatus: 429,
      code: 'RATE_LIMITED',
      message: `Too many chat messages sent. Please wait ${inMemoryCheck.retryAfterSeconds}s before sending again.`,
      retryAfterSeconds: inMemoryCheck.retryAfterSeconds,
    });
  }

  const windowStart = new Date(now.getTime() - windowMs);
  const recentCount = await stores.countRecentMessagesBySenderSince(
    senderObjectId,
    windowStart,
    assignmentId,
  );
  if (recentCount >= maxMessages) {
    throw new ChatDomainError({
      httpStatus: 429,
      code: 'RATE_LIMITED',
      message: `Rate limit reached (${maxMessages} messages per ${windowSeconds}s). Please wait briefly.`,
      retryAfterSeconds: windowSeconds,
    });
  }

  // 4. Transactional re-verification + idempotent persistence + non-admin EventOutbox enqueue.
  return stores.runInTransaction(async (session) => {
    const freshAssignment = await stores.findAssignmentById(assignmentId.toHexString(), session);
    if (!freshAssignment) {
      throw new ChatDomainError({
        httpStatus: 404,
        code: 'ASSIGNMENT_NOT_FOUND',
        message: 'Delivery assignment was not found.',
      });
    }

    const freshOrder = await stores.findOrderById(freshAssignment.orderId.toHexString(), session);
    if (!freshOrder) {
      throw new ChatDomainError({
        httpStatus: 404,
        code: 'ASSIGNMENT_NOT_FOUND',
        message: 'Associated order was not found.',
      });
    }

    // Re-read authoritative actor snapshot when DB-backed or validate provided actor on revoke race.
    const freshUsersMap = await stores.findUsersByIds(
      [
        senderObjectId.toHexString(),
        freshOrder.customerId.toHexString(),
        ...(freshAssignment.assignedTo ? [freshAssignment.assignedTo.toHexString()] : []),
      ],
      session,
    );

    const dbActor = freshUsersMap.get(senderObjectId.toHexString());
    const authoritativeActor: ChatActorSnapshot = dbActor
      ? {
          userId: dbActor._id.toHexString(),
          role: dbActor.role,
          status: dbActor.status,
          name: dbActor.name,
          activeOrderId: dbActor.activeOrderId ? dbActor.activeOrderId.toHexString() : null,
          activeAssignmentId: dbActor.activeAssignmentId
            ? dbActor.activeAssignmentId.toHexString()
            : null,
        }
      : input.actor;

    const freshAccess = evaluateActorAccessForRecords({
      actor: authoritativeActor,
      order: freshOrder,
      assignment: freshAssignment,
      now,
      retentionDays,
    });

    if (authoritativeActor.role === 'delivery') {
      if (
        authoritativeActor.activeAssignmentId !== undefined &&
        authoritativeActor.activeOrderId !== undefined &&
        (authoritativeActor.activeAssignmentId !== freshAssignment._id.toHexString() ||
          authoritativeActor.activeOrderId !== freshOrder._id.toHexString())
      ) {
        throw new ChatDomainError({
          httpStatus: 403,
          code: 'FORBIDDEN',
          message: 'Courier active assignment lock does not match this chat thread.',
        });
      }
    }

    if (!freshAccess.canSend) {
      throw new ChatDomainError({
        httpStatus: 409,
        code: 'CHAT_CLOSED',
        message: freshAccess.readOnlyReason ?? 'Chat is closed for this assignment.',
      });
    }

    const insertResult = await stores.insertMessageIdempotent(
      {
        orderId: freshOrder._id,
        assignmentId: freshAssignment._id,
        senderId: senderObjectId,
        senderRole: freshAccess.participantRole,
        clientMessageId,
        text,
        purgeAt: computeChatPurgeAt(now, retentionDays),
        createdAt: now,
      },
      session,
    );

    if (!insertResult.created && insertResult.record.text !== text) {
      throw new ChatDomainError({
        httpStatus: 409,
        code: 'MESSAGE_ID_CONFLICT',
        message: 'clientMessageId has already been used for a different message text.',
      });
    }

    const senderName =
      authoritativeActor.name ??
      resolveDisplayName(
        freshUsersMap,
        senderObjectId.toHexString(),
        freshAccess.participantRole === 'customer' ? freshOrder.customerName : 'Assigned Courier',
      ) ??
      (freshAccess.participantRole === 'customer' ? 'Customer' : 'Courier');

    const messageDto = toChatMessageDto(insertResult.record, senderName);
    const broadcastRooms = resolveLiveNotificationRooms({
      order: freshOrder,
      assignment: freshAssignment,
      isLiveAssignment: true,
    });

    if (insertResult.created && input.emitViaOutbox !== false) {
      const audienceUsers: string[] = [freshOrder.customerId.toHexString()];
      if (freshAssignment.assignedTo) {
        audienceUsers.push(freshAssignment.assignedTo.toHexString());
      }

      await stores.enqueueOutboxEvent(
        {
          eventId: `chat.message_created:${messageDto.id}`,
          eventType: 'chat.message_created',
          aggregateType: 'ChatMessage',
          aggregateId: insertResult.record._id.toHexString(),
          aggregateVersion: freshOrder.version,
          audience: {
            kind: 'assignment',
            assignmentId: freshAssignment._id.toHexString(),
            userIds: audienceUsers,
          },
          payload: { ...messageDto },
        },
        session,
      );
    }

    return {
      message: messageDto,
      isReplay: !insertResult.created,
      broadcastRooms,
    };
  });
}
